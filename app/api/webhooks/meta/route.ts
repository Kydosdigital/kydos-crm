import { createHmac, timingSafeEqual } from "crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { toE164 } from "@/lib/messaging";
import { fireTrigger } from "@/lib/automation";
import { notifyOwner } from "@/lib/notify";
import { sendMetaEvent } from "@/lib/capi";
import { metaInboundTime } from "@/lib/whatsappPolicy";
import { receiveSocialDM } from "@/lib/social";

// Subscribe to Page leadgen and messages, Instagram messages, and WhatsApp Business Account messages.

export function GET(req: Request) {
  const u = new URL(req.url);
  const token = process.env.META_VERIFY_TOKEN;
  if (token && u.searchParams.get("hub.mode") === "subscribe" && u.searchParams.get("hub.verify_token") === token) {
    return new Response(u.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

function validSignature(raw: string, header: string | null) {
  if (!process.env.META_APP_SECRET || !header) return false;
  const expected = "sha256=" + createHmac("sha256", process.env.META_APP_SECRET).update(raw).digest("hex");
  const a = Buffer.from(header), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

type LeadField = { name: string; values: string[] };

async function handleLead(wsId: string, leadgenId: string, formId?: string) {
  const db = supabaseAdmin();
  const token = process.env.META_PAGE_TOKEN;
  if (!token) return;
  const r = await fetch(`https://graph.facebook.com/v23.0/${leadgenId}`, { headers: { Authorization: `Bearer ${token}` } });
  const j = (await r.json()) as { field_data?: LeadField[]; error?: { message: string } };
  if (!r.ok || !j.field_data) {
    await notifyOwner(wsId, "Facebook lead could not be fetched", `Lead ${leadgenId}: ${j.error?.message ?? r.status}`);
    return;
  }
  const f = (...names: string[]) => j.field_data!.find((x) => names.includes(x.name.toLowerCase()))?.values?.[0]?.trim();
  const full = f("full_name", "name");
  const first = f("first_name") ?? full?.split(" ")[0];
  const last = f("last_name") ?? (full ? full.split(" ").slice(1).join(" ") : undefined);
  const email = f("email", "work_email")?.toLowerCase();
  const phone = toE164(f("phone_number", "phone", "work_phone_number"));
  const company = f("company_name", "company");
  if (!email && !phone) return;

  let q = db.from("contacts").select("id,tags").eq("workspace_id", wsId);
  q = email ? q.ilike("email", email) : q.eq("phone", phone!);
  const { data: existing } = await q.maybeSingle();
  let id = existing?.id as string | undefined;
  const isNew = !id;
  if (!id) {
    const { data } = await db.from("contacts").insert({
      workspace_id: wsId, first_name: first ?? null, last_name: last ?? null, email: email ?? null, phone, company: company ?? null,
      source: "facebook-lead-ad", tags: ["fb-lead"],
      consent_note: `Submitted Facebook lead form${formId ? ` ${formId}` : ""} at ${new Date().toISOString()}`,
    }).select("id").single();
    id = data?.id;
  } else if (!(existing!.tags ?? []).includes("fb-lead")) {
    await db.from("contacts").update({ tags: [...(existing!.tags ?? []), "fb-lead"] }).eq("id", id);
  }
  if (!id) return;
  await db.from("notes").insert({ workspace_id: wsId, contact_id: id, body: `Facebook lead ${leadgenId}: ${j.field_data.map((x) => `${x.name}=${x.values.join("/")}`).join("; ")}` });
  if (isNew) { await fireTrigger(wsId, id, { type: "contact_created" }); await sendMetaEvent(wsId, id, "Lead"); }
  await fireTrigger(wsId, id, { type: "form_submitted", form: "facebook" });
  await fireTrigger(wsId, id, { type: "tag_added", tag: "fb-lead" });
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (!validSignature(raw, req.headers.get("x-hub-signature-256"))) return new Response("Invalid signature", { status: 403 });
  let body;
  try { body = JSON.parse(raw); }
  catch { return new Response("Invalid payload", { status: 400 }); }
  if (!Array.isArray(body?.entry)) return new Response("Invalid payload", { status: 400 });

  const workspaceId = process.env.META_WORKSPACE_ID;
  const assetId = body.object === "page" ? process.env.META_PAGE_ID
    : body.object === "instagram" ? process.env.META_INSTAGRAM_ACCOUNT_ID
    : body.object === "whatsapp_business_account" ? process.env.WHATSAPP_WABA_ID
    : undefined;
  if (!workspaceId || !assetId) return new Response("ok");
  const entries = body.entry.filter((entry: { id?: string } | null) => String(entry?.id) === assetId);
  if (!entries.length) return new Response("ok");

  const db = supabaseAdmin();
  const { data: ws, error } = await db.from("workspaces").select("id").eq("id", workspaceId).maybeSingle();
  if (error) return new Response("Workspace unavailable", { status: 503 });
  if (!ws) return new Response("ok");

  for (const entry of entries) {
    // Messenger (object "page") and Instagram DMs (object "instagram") arrive as entry.messaging[]
    for (const ev of entry.messaging ?? []) {
      if (body.object !== "whatsapp_business_account" && ev.message && !ev.message.is_echo && ev.sender?.id) {
        try { await receiveSocialDM(ws.id, body.object === "instagram" ? "instagram" : "messenger", String(ev.sender.id), ev.message.text ?? "[attachment]", ev.message.mid); } catch (e) { console.error("dm", e); }
      }
    }
    for (const ch of entry.changes ?? []) {
      if (body.object === "page" && ch.field === "leadgen") {
        try { await handleLead(ws.id, ch.value.leadgen_id, ch.value.form_id); } catch (e) { console.error("lead", e); }
      }
      if (body.object === "whatsapp_business_account" && ch.field === "messages") {
        const v = ch.value ?? {};
        if (!process.env.WHATSAPP_PHONE_NUMBER_ID || String(v.metadata?.phone_number_id ?? "") !== process.env.WHATSAPP_PHONE_NUMBER_ID) continue;
        for (const m of v.messages ?? []) {
          const receivedAt=metaInboundTime(m.timestamp);
          if (!receivedAt || typeof m.id!=="string" || !m.id || !/^\d{7,15}$/.test(String(m.from))) continue;
          const phone = toE164("+" + String(m.from));
          let { data: c } = await db.from("contacts").select("id,sms_opt_out").eq("workspace_id", ws.id).eq("phone", phone!).maybeSingle();
          if (!c && phone) {
            const ins = await db.from("contacts").insert({ workspace_id: ws.id, phone, first_name: v.contacts?.[0]?.profile?.name ?? null, source: "inbound-whatsapp", tags: [] }).select("id,sms_opt_out").single();
            c = ins.data;
          }
          const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? `[${m.type}]`;
          if (c) {
            const stop=/^\s*(stop|unsubscribe|stopall|quit|end)\s*$/i.test(text);
            const {error}=await db.rpc("record_meta_whatsapp_inbound",{p_workspace:ws.id,p_contact:c.id,p_provider_id:m.id,p_received_at:receivedAt,p_body:text,p_stop:stop});
            if(error) return new Response("Inbound recording unavailable",{status:503});
            // Drain even for duplicate receipts; stored events survive retries and worker interruptions.
            const {error:replyError}=await db.rpc("process_marketing_reply_events",{p_limit:20,p_workspace:ws.id});
            if(replyError) return new Response("Reply processing unavailable",{status:503});
          }
        }
        for (const s of v.statuses ?? []) {
          const map: Record<string, string> = { delivered: "delivered", read: "delivered", failed: "failed", sent: "sent" };
          if (s.status === "delivered" || s.status === "read") {
            const { data: wm } = await db.from("messages").select("id,contact_id").eq("workspace_id",ws.id).eq("channel","whatsapp").eq("direction","out").eq("provider_id", s.id).maybeSingle();
            if (wm) await db.from("message_events").insert({ workspace_id: ws.id, message_id: wm.id, contact_id: wm.contact_id, type: s.status });
          }
          if (map[s.status]) await db.from("messages").update({ status: map[s.status], ...(s.status === "failed" ? { error: s.errors?.[0]?.title } : {}) }).eq("workspace_id",ws.id).eq("channel","whatsapp").eq("direction","out").eq("provider_id", s.id);
        }
      }
    }
  }
  return new Response("ok");
}
