"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { supabaseServer } from "@/lib/supabase/server";
import { requireAdmin, requireStaff } from "@/lib/workspace";
import { logActivity } from "@/lib/log";
import { billingSettings, createDocument, documentFields, recordPayment, runSeries, sendDocument, textDocument, type DocumentInput, type Series } from "@/lib/accounting";
import { expireSession } from "@/lib/stripe";
import { addDays, buildSchedule, cleanItems, gbp, today, totals, type DiscountType } from "@/lib/money";

type Db = Awaited<ReturnType<typeof supabaseServer>>;

const text = (fd: FormData, k: string, max = 4000) => String(fd.get(k) ?? "").trim().slice(0, max) || null;
const date = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) && !Number.isNaN(Date.parse(String(v))) ? String(v) : null);
const num = (v: unknown, min = 0, max = 10_000_000) => Math.min(max, Math.max(min, Number(v) || 0));
function fail(path: string, message: string): never {
  redirect(`${path}${path.includes("?") ? "&" : "?"}error=${encodeURIComponent(message)}`);
}
const done = (path: string, message: string) => redirect(`${path}${path.includes("?") ? "&" : "?"}ok=${encodeURIComponent(message)}`);

function json(fd: FormData, k: string): unknown {
  try { return JSON.parse(String(fd.get(k) ?? "[]")); } catch { return []; }
}

async function contactOk(db: Db, wsId: string, id: string) {
  const { data } = await db.from("contacts").select("id").eq("id", id).eq("workspace_id", wsId).maybeSingle();
  return !!data;
}

/** Reads the shared line item form. Returns the input or a message explaining what is missing. */
async function readDocument(db: Db, wsId: string, fd: FormData): Promise<{ input: DocumentInput } | { problem: string }> {
  const settings = await billingSettings(db, wsId);
  const contactId = String(fd.get("contact_id") ?? "");
  if (!(await contactOk(db, wsId, contactId))) return { problem: "Choose a contact" };
  const items = cleanItems(json(fd, "items"), settings.vat_registered);
  if (!items.length) return { problem: "Add at least one line with a description and quantity" };
  const kind = fd.get("kind") === "estimate" ? "estimate" : "invoice";
  const discountType = (["flat", "percent"].includes(String(fd.get("discount_type"))) ? String(fd.get("discount_type")) : "none") as DiscountType;
  const discountValue = discountType === "none" ? 0 : num(fd.get("discount_value"), 0, discountType === "percent" ? 100 : 10_000_000);
  const pricesIncludeVat = settings.vat_registered && fd.get("prices_include_vat") === "on";
  const total = totals(items, discountType, discountValue, pricesIncludeVat).total;
  if (total <= 0) return { problem: "The total must be more than zero" };
  if (total > 999_999.99) return { problem: "The total is too large for one card payment" };
  const issueDate = date(fd.get("issue_date")) ?? today();
  const dueDate = date(fd.get("due_date")) ?? (kind === "invoice" ? addDays(issueDate, settings.due_days) : null);
  const rows = (json(fd, "schedule") as { label?: string; value?: number; unit?: string; due_date?: string }[]) ?? [];
  const built = buildSchedule(total, (Array.isArray(rows) ? rows.slice(0, 24) : []).map((r) => ({ label: String(r.label ?? ""), value: num(r.value), unit: r.unit === "amount" ? "amount" : "percent", due_date: date(r.due_date) })));
  if ("error" in built) return { problem: built.error };
  return { input: { contactId, kind, items, discountType, discountValue, pricesIncludeVat, issueDate, dueDate, notes: text(fd, "notes"), terms: text(fd, "terms"), schedule: built.schedule } };
}

export async function saveDocument(_prev: { error: string } | null, fd: FormData): Promise<{ error: string }> {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const read = await readDocument(db, ws.id, fd);
  if ("problem" in read) return { error: read.problem };
  const id = String(fd.get("id") ?? "");
  let docId = id;
  if (id) {
    // Once money has been taken the document is a record and can no longer be rewritten.
    const { data: old } = await db.from("invoices").select("status,amount_paid,late_fee,stripe_session_id,kind,response").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
    if (!old || !["draft", "sent"].includes(old.status) || Number(old.amount_paid) !== 0 || old.response) return { error: "This document can no longer be edited" };
    const fields = documentFields({ ...read.input, kind: old.kind });
    const { error } = await db.from("invoices").update({ ...fields, late_fee: 0, reminders_sent: [], stripe_session_id: null, stripe_session_amount: null }).eq("id", id).eq("workspace_id", ws.id).eq("amount_paid", 0);
    if (error) return { error: error.message };
    if (old.stripe_session_id) await expireSession(old.stripe_session_id);
    await logActivity(ws.id, "user", "edited a document", "invoice", id);
  } else {
    const made = await createDocument(db, ws.id, await billingSettings(db, ws.id), read.input);
    if (!made.doc) return { error: made.error ?? "Could not create" };
    docId = made.doc.id;
    await logActivity(ws.id, "user", `created ${read.input.kind} ${made.doc.number}`, "invoice", docId);
  }
  if (fd.get("then") === "send") {
    const r = await sendDocument(db, ws, docId);
    revalidatePath("/invoices");
    if (!r.ok) fail(`/invoices/${docId}`, `Saved, but not sent. ${r.error}`);
    done(`/invoices/${docId}`, "Saved and emailed");
  }
  revalidatePath("/invoices");
  done(`/invoices/${docId}`, "Saved");
  return { error: "" };
}

export async function emailDocument(fd: FormData) {
  const { ws } = await requireStaff();
  const id = String(fd.get("id"));
  const r = await sendDocument(await supabaseServer(), ws, id);
  revalidatePath("/invoices");
  if (!r.ok) fail(`/invoices/${id}`, r.error);
  done(`/invoices/${id}`, "Email sent");
}

export async function messageDocument(fd: FormData) {
  const { ws } = await requireStaff();
  const id = String(fd.get("id"));
  const r = await textDocument(await supabaseServer(), ws, id, fd.get("channel") === "whatsapp" ? "whatsapp" : "sms");
  if (!r.ok) fail(`/invoices/${id}`, r.error);
  done(`/invoices/${id}`, "Message sent");
}

export async function addPayment(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("id"));
  const { data: inv } = await db.from("invoices").select("id").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!inv) fail("/invoices", "Invoice not found");
  const refund = fd.get("direction") === "refund";
  const amount = Math.round(num(fd.get("amount")) * 100) / 100;
  if (!amount) fail(`/invoices/${id}`, "Enter an amount");
  const method = (["bank", "cash", "cheque", "card"].includes(String(fd.get("method"))) ? String(fd.get("method")) : "other") as "bank" | "cash" | "cheque" | "card" | "other";
  const day = date(fd.get("paid_on"));
  const res = await recordPayment(db, id, { amount: refund ? -amount : amount, method, reference: text(fd, "reference", 200), paidAt: day && day !== today() ? `${day}T12:00:00Z` : undefined });
  if (res.error) fail(`/invoices/${id}`, res.error);
  revalidatePath("/invoices");
  done(`/invoices/${id}`, `${refund ? "Refund" : "Payment"} of ${gbp(amount)} recorded`);
}

export async function voidDocument(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("id"));
  const { data, error } = await db.from("invoices").update({ status: "void" }).eq("id", id).eq("workspace_id", ws.id).in("status", ["draft", "sent"]).eq("amount_paid", 0).select("stripe_session_id").maybeSingle();
  if (error || !data) fail(`/invoices/${id}`, "Only an unpaid document can be voided. Record a refund first if money was taken.");
  if (data.stripe_session_id) await expireSession(data.stripe_session_id);
  await logActivity(ws.id, "user", "voided a document", "invoice", id);
  revalidatePath("/invoices");
  done(`/invoices/${id}`, "Voided");
}

export async function deleteDraft(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("id"));
  const { data } = await db.from("invoices").delete().eq("id", id).eq("workspace_id", ws.id).eq("status", "draft").eq("amount_paid", 0).is("sent_at", null).select("number").maybeSingle();
  if (!data) fail(`/invoices/${id}`, "Only a draft that was never sent can be deleted");
  await logActivity(ws.id, "user", `deleted draft ${data.number}`, "invoice", id);
  revalidatePath("/invoices");
  done("/invoices", `Draft ${data.number} deleted`);
}

/** Copies a document. With to=invoice an estimate becomes an invoice and stays linked to it. */
export async function copyDocument(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("id"));
  const convert = fd.get("to") === "invoice";
  const { data: src } = await db.from("invoices").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!src) fail("/invoices", "Not found");
  if (convert && (src.kind !== "estimate" || src.status === "void" || src.response === "declined")) fail(`/invoices/${id}`, "This estimate cannot be converted");
  const settings = await billingSettings(db, ws.id);
  // Rows made before line items existed have only a description and an amount.
  const items = src.items?.length ? src.items : [{ description: src.description, qty: 1, unit_price: Number(src.amount_gbp), vat_rate: 0 }];
  const made = await createDocument(db, ws.id, settings, {
    contactId: src.contact_id, kind: convert ? "invoice" : src.kind, items: cleanItems(items, settings.vat_registered),
    discountType: src.discount_type, discountValue: Number(src.discount_value), pricesIncludeVat: settings.vat_registered && src.prices_include_vat,
    issueDate: today(), dueDate: src.kind === "invoice" || convert ? addDays(today(), settings.due_days) : null,
    notes: src.notes, terms: src.terms, schedule: convert ? src.schedule ?? [] : [], convertedFrom: convert ? src.id : null,
  });
  if (!made.doc) fail(`/invoices/${id}`, made.code === "23505" ? "This estimate has already been converted" : made.error ?? "Could not copy");
  revalidatePath("/invoices");
  done(`/invoices/${made.doc.id}`, convert ? `Invoice ${made.doc.number} created from the estimate` : `Copied as ${made.doc.number}`);
}

// ───────── Recurring invoices ─────────

export async function saveSeries(_prev: { error: string } | null, fd: FormData): Promise<{ error: string }> {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const read = await readDocument(db, ws.id, fd);
  if ("problem" in read) return { error: read.problem };
  const d = read.input;
  const unit = (["day", "week", "month", "year"].includes(String(fd.get("interval_unit"))) ? String(fd.get("interval_unit")) : "month") as Series["interval_unit"];
  const start = date(fd.get("start_date")) ?? today();
  if (start < today()) return { error: "The first invoice date cannot be in the past" };
  const end = date(fd.get("end_date"));
  if (end && end < start) return { error: "The end date is before the start date" };
  const max = Math.floor(num(fd.get("max_count"), 0, 1000)) || null;
  const { data, error } = await db.from("recurring_invoices").insert({
    workspace_id: ws.id, contact_id: d.contactId, title: text(fd, "title", 200) ?? d.items[0].description.slice(0, 200), items: d.items,
    discount_type: d.discountType, discount_value: d.discountValue, prices_include_vat: d.pricesIncludeVat, notes: d.notes,
    interval_unit: unit, interval_count: Math.floor(num(fd.get("interval_count"), 1, 52)), start_date: start, next_date: start, end_date: end, max_count: max,
    due_days: Math.floor(num(fd.get("due_days"), 0, 365)), send_automatically: fd.get("send_automatically") === "on", auto_charge: fd.get("auto_charge") === "on",
  }).select("*").single();
  if (error || !data) return { error: error?.message ?? "Could not create" };
  await logActivity(ws.id, "user", "created a recurring invoice", "recurring_invoice", data.id);
  // One starting today goes out now rather than waiting for tomorrow morning's run.
  if (start === today()) await runSeries(data as Series);
  revalidatePath("/invoices/recurring");
  done("/invoices/recurring", start === today() ? "Recurring invoice created and the first one raised" : "Recurring invoice scheduled");
  return { error: "" };
}

export async function setSeriesStatus(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const status = String(fd.get("status"));
  if (!["active", "paused", "cancelled"].includes(status)) return;
  const id = String(fd.get("id"));
  const { data: s } = await db.from("recurring_invoices").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!s || s.status === "completed" || s.status === "cancelled") return;
  // Resuming does not back-bill the dates missed while paused.
  const next = status === "active" && s.next_date < today() ? today() : s.next_date;
  await db.from("recurring_invoices").update({ status, next_date: next }).eq("id", id).eq("workspace_id", ws.id);
  await logActivity(ws.id, "user", `recurring invoice ${status}`, "recurring_invoice", id);
  revalidatePath("/invoices/recurring");
}

export async function forgetCard(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  await db.from("recurring_invoices").update({ auto_charge: false, stripe_customer_id: null, stripe_payment_method_id: null }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id);
  revalidatePath("/invoices/recurring");
}

// ───────── Products ─────────

export async function saveProduct(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const name = text(fd, "name", 200);
  if (!name) fail("/invoices/products", "Give the product a name");
  const row = { name, description: text(fd, "description", 500), unit_price: Math.round(num(fd.get("unit_price")) * 100) / 100, vat_rate: num(fd.get("vat_rate"), 0, 100) };
  const id = String(fd.get("id") ?? "");
  const { error } = id
    ? await db.from("products").update(row).eq("id", id).eq("workspace_id", ws.id)
    : await db.from("products").insert({ ...row, workspace_id: ws.id });
  if (error) fail("/invoices/products", error.message);
  revalidatePath("/invoices/products");
}

export async function archiveProduct(fd: FormData) {
  const { ws } = await requireStaff();
  await (await supabaseServer()).from("products").update({ active: false }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id);
  revalidatePath("/invoices/products");
}

// ───────── Settings ─────────

export async function saveBillingSettings(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const old = await billingSettings(db, ws.id);
  const lateOn = fd.get("late_fee_enabled") === "on";
  const offsets = [...new Set(String(fd.get("reminder_offsets") ?? "").split(/[,\s]+/).filter(Boolean).map(Number).filter((n) => Number.isInteger(n) && n >= -60 && n <= 365))].sort((a, b) => a - b).slice(0, 10);
  const prefix = (k: string, d: string) => (text(fd, k, 10) ?? d).replace(/[^A-Za-z0-9/-]/g, "") || d;
  const { error } = await db.from("billing_settings").upsert({
    workspace_id: ws.id,
    vat_registered: fd.get("vat_registered") === "on", vat_number: text(fd, "vat_number", 20), default_vat_rate: num(fd.get("default_vat_rate"), 0, 100),
    invoice_prefix: prefix("invoice_prefix", "INV-"), estimate_prefix: prefix("estimate_prefix", "EST-"),
    due_days: Math.floor(num(fd.get("due_days"), 0, 365)), terms: text(fd, "terms"), payment_instructions: text(fd, "payment_instructions", 1000),
    reminders_enabled: fd.get("reminders_enabled") === "on", reminder_offsets: offsets,
    late_fee_enabled: lateOn, late_fee_type: fd.get("late_fee_type") === "percent" ? "percent" : "flat", late_fee_value: num(fd.get("late_fee_value"), 0, 10000),
    late_fee_grace_days: Math.floor(num(fd.get("late_fee_grace_days"), 0, 365)),
    // Late fees apply only to invoices issued from the day they are switched on.
    late_fee_since: lateOn ? (old.late_fee_enabled && old.late_fee_since ? old.late_fee_since : today()) : null,
    updated_at: new Date().toISOString(),
  });
  if (error) fail("/invoices/settings", error.message);
  revalidatePath("/invoices/settings");
  done("/invoices/settings", "Settings saved");
}
