// Server-side billing: creating, sending, taking payment for and chasing invoices.
// Callers check the signed-in user's role first, or are the scheduler or a verified webhook.
import type { SupabaseClient } from "@supabase/supabase-js";
import { nextNumber, payLink, viewLink } from "./billing";
import { addDays, balanceOf, dueNow, gbp, lateFee, nextDate, reminderDue, today, totals, type DiscountType, type Instalment, type Item } from "./money";
import { chargeSavedCard, expireSession } from "./stripe";
import { supabaseAdmin } from "./supabase/admin";
import { sendEmail, sendSms } from "./messaging";
import { fireTrigger } from "./automation";
import { notifyOwner } from "./notify";
import { sendMetaEvent } from "./capi";
import { logActivity } from "./log";

export type BillingSettings = {
  vat_registered: boolean; vat_number: string | null; default_vat_rate: number;
  invoice_prefix: string; estimate_prefix: string; due_days: number; terms: string | null; payment_instructions: string | null;
  reminders_enabled: boolean; reminder_offsets: number[];
  late_fee_enabled: boolean; late_fee_type: "flat" | "percent"; late_fee_value: number; late_fee_grace_days: number; late_fee_since: string | null;
};

export const DEFAULT_SETTINGS: BillingSettings = {
  vat_registered: false, vat_number: null, default_vat_rate: 20, invoice_prefix: "INV-", estimate_prefix: "EST-", due_days: 14,
  terms: null, payment_instructions: null, reminders_enabled: false, reminder_offsets: [-3, 0, 7, 14],
  late_fee_enabled: false, late_fee_type: "flat", late_fee_value: 0, late_fee_grace_days: 7, late_fee_since: null,
};

export async function billingSettings(db: SupabaseClient, wsId: string): Promise<BillingSettings> {
  const { data } = await db.from("billing_settings").select("*").eq("workspace_id", wsId).maybeSingle();
  return data ? { ...DEFAULT_SETTINGS, ...data } : DEFAULT_SETTINGS;
}

export type DocumentInput = {
  contactId: string;
  kind: "invoice" | "estimate";
  items: Item[];
  discountType: DiscountType;
  discountValue: number;
  pricesIncludeVat: boolean;
  issueDate: string;
  dueDate: string | null;
  notes: string | null;
  terms: string | null;
  schedule: Instalment[];
  recurringId?: string | null;
  convertedFrom?: string | null;
};

/** The stored columns derived from a document's lines. */
export function documentFields(d: DocumentInput) {
  const t = totals(d.items, d.discountType, d.discountValue, d.pricesIncludeVat);
  const first = d.items[0]?.description ?? "Services";
  return {
    contact_id: d.contactId, kind: d.kind, items: d.items,
    description: d.items.length > 1 ? `${first} (+${d.items.length - 1} more)` : first,
    discount_type: d.discountType, discount_value: d.discountValue, prices_include_vat: d.pricesIncludeVat,
    subtotal: t.subtotal, discount_amount: t.discount, vat_amount: t.vat, amount_gbp: t.total,
    issue_date: d.issueDate, due_date: d.dueDate, notes: d.notes, terms: d.terms, schedule: d.schedule,
  };
}

/** Inserts a numbered invoice or estimate. Retries when another one took the number first. */
export async function createDocument(db: SupabaseClient, wsId: string, settings: BillingSettings, d: DocumentInput) {
  const prefix = d.kind === "estimate" ? settings.estimate_prefix : settings.invoice_prefix;
  const { data: recent } = await db.from("invoices").select("number").eq("workspace_id", wsId).eq("kind", d.kind).order("created_at", { ascending: false }).limit(200);
  const issued = (recent ?? []).map((r) => r.number as string);
  const row = { ...documentFields(d), workspace_id: wsId, recurring_id: d.recurringId ?? null, converted_from: d.convertedFrom ?? null };
  for (let attempt = 0; attempt < 8; attempt++) {
    const { data, error } = await db.from("invoices").insert({ ...row, number: nextNumber(prefix, issued, attempt) }).select("*").single();
    if (data) return { doc: data };
    // Only a clash on the number is worth another try.
    if (error?.code !== "23505" || !/number/.test(error.message)) return { error: error?.message ?? "Could not create", code: error?.code };
  }
  return { error: "Could not allocate a document number" };
}

type Ws = Parameters<typeof sendEmail>[0];

/** Emails a document to its contact and marks it sent. */
export async function sendDocument(db: SupabaseClient, ws: Ws, id: string, intro?: string) {
  const { data: inv } = await db.from("invoices").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!inv || inv.status === "void" || inv.status === "paid") return { ok: false as const, error: "This document can no longer be sent" };
  const { data: c } = await db.from("contacts").select("*").eq("id", inv.contact_id).eq("workspace_id", ws.id).maybeSingle();
  if (!c) return { ok: false as const, error: "Contact not found" };
  if (!c.email) return { ok: false as const, error: "The contact has no email address" };
  const estimate = inv.kind === "estimate";
  const noun = estimate ? "estimate" : "invoice";
  const due = dueNow(inv);
  const money = estimate || due.amount === Number(inv.amount_gbp)
    ? gbp(inv.amount_gbp)
    : `${gbp(inv.amount_gbp)}, of which ${gbp(due.amount)}${due.label ? ` (${due.label.toLowerCase()})` : ""} is due now`;
  const when = !estimate && due.due_date ? ` Due ${longDate(due.due_date)}.` : "";
  const action = estimate ? "View and accept estimate" : "View and pay invoice";
  const body = `Hi ${c.first_name || "there"},\n\n${intro ?? `Here is your ${noun} ${inv.number} for ${money}.${when}`}\n\n[button: ${action} | ${viewLink(inv.id)}]\n\nThank you,\n${ws.name}`;
  const r = await sendEmail(ws, c, `${estimate ? "Estimate" : "Invoice"} ${inv.number} from ${ws.name}`, body);
  if (!r.ok) return { ok: false as const, error: "The email could not be sent. Check the contact and the email settings." };
  const patch = { status: "sent", sent_at: new Date().toISOString(), ...(!estimate && process.env.STRIPE_SECRET_KEY ? { pay_url: payLink("invoice", inv.id) } : {}) };
  await db.from("invoices").update(patch).eq("id", inv.id).eq("workspace_id", ws.id);
  return { ok: true as const };
}

/** Text the client a link to the document. Needs an SMS or WhatsApp sender on the workspace. */
export async function textDocument(db: SupabaseClient, ws: Ws, id: string, channel: "sms" | "whatsapp") {
  const { data: inv } = await db.from("invoices").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!inv || inv.status === "void" || inv.status === "paid") return { ok: false as const, error: "This document can no longer be sent" };
  const { data: c } = await db.from("contacts").select("*").eq("id", inv.contact_id).eq("workspace_id", ws.id).maybeSingle();
  if (!c) return { ok: false as const, error: "Contact not found" };
  const r = await sendSms(ws, c, `${ws.name}: ${inv.kind} ${inv.number} for ${gbp(inv.amount_gbp)}. ${viewLink(inv.id)}`, channel);
  if (!r.ok) return { ok: false as const, error: `The message could not be sent (${r.error})` };
  await db.from("invoices").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", inv.id);
  return { ok: true as const };
}

export const longDate = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "long", year: "numeric" });

type Payment = { amount: number; method: "card" | "bank" | "cash" | "cheque" | "other"; reference?: string | null; stripeKey?: string | null; paymentIntent?: string | null; paidAt?: string };

/**
 * Records money against an invoice and, when it becomes fully paid, runs the follow-on actions once.
 * Pass the signed-in client for manual entries so row security applies; webhooks pass the service client.
 */
export async function recordPayment(db: SupabaseClient, invoiceId: string, p: Payment) {
  const { data, error } = await db.rpc("record_payment", {
    p_invoice: invoiceId, p_amount: p.amount, p_method: p.method, p_reference: p.reference ?? null,
    p_stripe_key: p.stripeKey ?? null, p_payment_intent: p.paymentIntent ?? null, p_paid_at: p.paidAt ?? new Date().toISOString(),
  });
  if (error) return { error: error.message as string };
  const result = (Array.isArray(data) ? data[0] : data) as { applied: boolean; newly_paid: boolean; balance: number; prior_status: string };
  if (result.applied && p.amount > 0) await afterPayment(invoiceId, p.amount, result);
  return { result };
}

async function afterPayment(invoiceId: string, amount: number, result: { newly_paid: boolean; balance: number; prior_status: string }) {
  const db = supabaseAdmin();
  const { data: inv } = await db.from("invoices").select("*").eq("id", invoiceId).single();
  if (!inv) return;
  // A part-used checkout would ask for the old amount.
  if (inv.stripe_session_id) await expireSession(inv.stripe_session_id);
  await db.from("invoices").update({ stripe_session_id: null, stripe_session_amount: null }).eq("id", inv.id);
  await db.from("notes").insert({ workspace_id: inv.workspace_id, contact_id: inv.contact_id, body: `Payment of ${gbp(amount)} on invoice ${inv.number}${Number(result.balance) > 0 ? `, ${gbp(result.balance)} still to pay` : ""}` });
  await logActivity(inv.workspace_id, "billing", "payment recorded", "invoice", inv.id, gbp(amount));
  if (result.prior_status === "void" || result.prior_status === "paid" || Number(result.balance) < 0) {
    await notifyOwner(inv.workspace_id, `Check payment for ${inv.number}`, `${gbp(amount)} arrived although the invoice was ${result.prior_status === "sent" ? "already covered" : result.prior_status}. Check Stripe and refund if needed.`);
    return;
  }
  await sendMetaEvent(inv.workspace_id, inv.contact_id, "Purchase", amount);
  if (!result.newly_paid) {
    await notifyOwner(inv.workspace_id, `Part payment on ${inv.number}`, `${gbp(amount)} received, ${gbp(result.balance)} still to pay.`);
    return;
  }
  const { data: c } = await db.from("contacts").select("tags").eq("id", inv.contact_id).single();
  if (!(c?.tags ?? []).includes("paid")) await db.from("contacts").update({ tags: [...(c?.tags ?? []), "paid"] }).eq("id", inv.contact_id);
  await fireTrigger(inv.workspace_id, inv.contact_id, { type: "tag_added", tag: "paid" });
  await fireTrigger(inv.workspace_id, inv.contact_id, { type: "invoice_paid" });
  await notifyOwner(inv.workspace_id, `Invoice ${inv.number} paid`, `${gbp(amount)} received for ${inv.description}. The invoice is now paid in full.`);
}

export type Series = {
  id: string; workspace_id: string; contact_id: string; title: string; items: Item[]; discount_type: DiscountType; discount_value: number;
  prices_include_vat: boolean; notes: string | null; interval_unit: "day" | "week" | "month" | "year"; interval_count: number;
  start_date: string; next_date: string; end_date: string | null; max_count: number | null; generated_count: number;
  send_automatically: boolean; due_days: number; auto_charge: boolean; stripe_customer_id: string | null; stripe_payment_method_id: string | null; status: string;
};

/** Raises the next invoice of one series if it is due, sends it and charges the saved card when asked to. */
export async function runSeries(series: Series, on = today()) {
  const db = supabaseAdmin();
  if (series.status !== "active" || series.next_date > on) return false;
  const { data: ws } = await db.from("workspaces").select("*").eq("id", series.workspace_id).single();
  if (!ws) return false;
  const settings = await billingSettings(db, series.workspace_id);
  const issueDate = series.next_date;
  const items = settings.vat_registered ? series.items : series.items.map((i) => ({ ...i, vat_rate: 0 }));
  const made = await createDocument(db, series.workspace_id, settings, {
    contactId: series.contact_id, kind: "invoice", items, discountType: series.discount_type, discountValue: Number(series.discount_value),
    pricesIncludeVat: series.prices_include_vat, issueDate, dueDate: addDays(issueDate < on ? on : issueDate, series.due_days),
    notes: series.notes, terms: settings.terms, schedule: [], recurringId: series.id,
  });
  // A duplicate (series and date) means an earlier run raised it but did not get as far as moving the date on.
  if (made.error && made.code !== "23505") {
    await notifyOwner(series.workspace_id, "Recurring invoice failed", `${series.title}: ${made.error}`);
    return false;
  }
  const count = series.generated_count + 1;
  const next = nextDate(issueDate, series.interval_unit, series.interval_count, series.start_date);
  const finished = (series.max_count != null && count >= series.max_count) || (series.end_date != null && next > series.end_date);
  await db.from("recurring_invoices").update({ generated_count: count, next_date: next, status: finished ? "completed" : "active" })
    .eq("id", series.id).eq("next_date", issueDate);
  const inv = made.doc;
  if (!inv) return false;
  await logActivity(series.workspace_id, "scheduler", `recurring invoice ${inv.number} raised`, "invoice", inv.id, gbp(inv.amount_gbp));

  const charge = series.auto_charge && series.stripe_customer_id && series.stripe_payment_method_id && Number(inv.amount_gbp) >= 0.3;
  if (charge) {
    try {
      const paid = await chargeSavedCard({ invoiceId: inv.id, description: `${inv.number}: ${inv.description}`, amount_gbp: Number(inv.amount_gbp), customerId: series.stripe_customer_id!, paymentMethodId: series.stripe_payment_method_id! });
      if (paid?.status === "succeeded") {
        await db.from("invoices").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", inv.id);
        const saved = await recordPayment(db, inv.id, { amount: Number(inv.amount_gbp), method: "card", reference: "Saved card", stripeKey: paid.id, paymentIntent: paid.id });
        if (saved.error) await notifyOwner(series.workspace_id, `Record payment for ${inv.number}`, `The card was charged (${paid.id}) but the payment was not saved: ${saved.error}`);
        if (series.send_automatically) await emailReceipt(ws, inv);
        return true;
      }
      // Still processing: Stripe reports the result by webhook, so do not ask the client to pay a second time.
      if (paid?.status === "processing") {
        await db.from("invoices").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", inv.id);
        return true;
      }
      await notifyOwner(series.workspace_id, `Card not charged for ${inv.number}`, `Stripe returned "${paid?.status ?? "no key"}". The client has been asked to pay by link.`);
    } catch (e) {
      await notifyOwner(series.workspace_id, `Card not charged for ${inv.number}`, `${String(e)}. The client has been asked to pay by link.`);
    }
  }
  if (series.send_automatically || charge) {
    const r = await sendDocument(db, ws, inv.id, charge ? `We could not take the automatic payment for invoice ${inv.number} (${gbp(inv.amount_gbp)}). Please pay using the link below.` : undefined);
    if (!r.ok) await notifyOwner(series.workspace_id, `${inv.number} was not sent`, r.error);
  }
  return true;
}

async function emailReceipt(ws: Ws, inv: { id: string; number: string; contact_id: string; amount_gbp: number }) {
  const db = supabaseAdmin();
  const { data: c } = await db.from("contacts").select("*").eq("id", inv.contact_id).maybeSingle();
  if (!c?.email) return;
  await sendEmail(ws, c, `Receipt for invoice ${inv.number} from ${ws.name}`, `Hi ${c.first_name || "there"},\n\nWe have taken ${gbp(inv.amount_gbp)} from your saved card for invoice ${inv.number}.\n\n[button: View receipt | ${viewLink(inv.id)}]\n\nThank you,\n${ws.name}`);
}

/** Daily billing run: recurring invoices, then late fees, then reminders. Each part is capped to stay within the function time limit. */
export async function runBilling() {
  const db = supabaseAdmin();
  const on = today();
  let raised = 0, fees = 0, reminders = 0;

  const { data: due } = await db.from("recurring_invoices").select("*").eq("status", "active").lte("next_date", on).order("next_date").limit(20);
  for (const s of (due ?? []) as Series[]) {
    try { if (await runSeries(s, on)) raised++; } catch (e) { console.error("recurring invoice", s.id, e); }
  }

  const { data: rows } = await db.from("billing_settings").select("*").or("reminders_enabled.eq.true,late_fee_enabled.eq.true");
  for (const row of rows ?? []) {
    const settings: BillingSettings = { ...DEFAULT_SETTINGS, ...row };
    const { data: ws } = await db.from("workspaces").select("*").eq("id", row.workspace_id).single();
    if (!ws) continue;
    const { data: open } = await db.from("invoices").select("*").eq("workspace_id", ws.id).eq("kind", "invoice").eq("status", "sent").order("due_date").limit(300);
    for (const inv of open ?? []) {
      if (Number(inv.amount_refunded) > 0 || balanceOf(inv) <= 0) continue;
      const next = dueNow(inv);
      if (!next.due_date) continue;
      // Late fees apply once, and only to invoices issued after the setting was switched on.
      if (settings.late_fee_enabled && settings.late_fee_since && inv.issue_date >= settings.late_fee_since && Number(inv.late_fee) === 0
        && addDays(next.due_date, settings.late_fee_grace_days) < on) {
        const fee = lateFee(balanceOf(inv), settings.late_fee_type, Number(settings.late_fee_value));
        if (fee > 0) {
          const amount = Math.round((Number(inv.amount_gbp) + fee) * 100) / 100;
          await db.from("invoices").update({ late_fee: fee, amount_gbp: amount, stripe_session_id: null, stripe_session_amount: null }).eq("id", inv.id).eq("late_fee", 0);
          if (inv.stripe_session_id) await expireSession(inv.stripe_session_id);
          await logActivity(ws.id, "scheduler", `late fee added to ${inv.number}`, "invoice", inv.id, gbp(fee));
          Object.assign(inv, { late_fee: fee, amount_gbp: amount });
          fees++;
        }
      }
      // At most 40 emails a run, and none on the day the invoice itself went out.
      if (!settings.reminders_enabled || reminders >= 40 || !inv.sent_at || today(new Date(inv.sent_at)) === on) continue;
      const sent = (inv.reminders_sent ?? []) as string[];
      const r = reminderDue(next.due_date, on, settings.reminder_offsets, sent);
      if (!r) continue;
      const amount = dueNow(inv).amount;
      const line = r.offset < 0 ? `A reminder that ${gbp(amount)} on invoice ${inv.number} is due on ${longDate(next.due_date)}.`
        : r.offset === 0 ? `A reminder that ${gbp(amount)} on invoice ${inv.number} is due today.`
          : `Invoice ${inv.number} is overdue. ${gbp(amount)} was due on ${longDate(next.due_date)}.`;
      // Marked before sending: a missed reminder is better than one that repeats every day.
      await db.from("invoices").update({ reminders_sent: [...sent, ...r.mark] }).eq("id", inv.id);
      const out = await sendDocument(db, ws, inv.id, line);
      if (out.ok) reminders++;
    }
  }
  return { raised, fees, reminders };
}
