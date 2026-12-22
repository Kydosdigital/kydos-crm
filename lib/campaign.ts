import { supabaseAdmin } from "./supabase/admin";
import { sendEmail, sendSms, render } from "./messaging";
import { sendWhatsAppTemplate } from "./whatsapp";
import { matchList } from "./lists";

export type Channel = "email" | "sms" | "whatsapp";
export const CAP: Record<Channel, number> = { email: 90, sms: 100, whatsapp: 100 };
type Contact = Awaited<ReturnType<typeof matchList>>[number];

/** Exact eligible count for a tag, or a completely evaluated smart list.
 * A cap is a hard pre-send guard, never permission to silently truncate.
 */
export async function audience(wsId: string, a: { tag?: string | null; listId?: string | null }, channel: Channel) {
  const db = supabaseAdmin();
  if (a.listId) {
    const { data: l, error } = await db.from("smart_lists").select("filter").eq("id", a.listId).eq("workspace_id", wsId).single();
    if (error || !l) throw new Error("Smart list not found.");
    const people = await matchList(wsId, l.filter, {requireComplete:true});
    const ok = people.filter(c => channel === "email" ? c.email?.trim() && !c.email_opt_out : c.phone?.trim() && !(channel==='whatsapp'?(c.whatsapp_opt_out??c.sms_opt_out):c.sms_opt_out));
    return {total:ok.length,people:ok.length <= CAP[channel] ? ok : []};
  }
  if (!a.tag) throw new Error("Select a campaign audience.");
  const field=channel==="email" ? "email" : "phone";
  const optOut=channel==="email" ? "email_opt_out" : "sms_opt_out";
  let query=db.from("contacts").select("*",{count:"exact"}).eq("workspace_id",wsId).contains("tags",[a.tag]);
  query=channel==="whatsapp"?query.or("whatsapp_opt_out.eq.false,and(whatsapp_opt_out.is.null,sms_opt_out.eq.false)"):query.eq(optOut,false);
  const r=await query.not(field,"is",null).neq(field,"").order("id").limit(CAP[channel]+1);
  if (r.error || r.count === null || (r.count <= CAP[channel] && (r.data ?? []).length !== r.count)) throw new Error("Campaign audience could not be completely evaluated.");
  return {total:r.count,people:r.count <= CAP[channel] ? (r.data ?? []) as Contact[] : []};
}

export type Message = { channel: Channel; subject?: string | null; body?: string | null; wa_template?: string | null; wa_lang?: string | null };

/** Sends one campaign message to one contact. SMS gets an opt-out line; WhatsApp must be an approved template, whose variables come from the body (one per line). */
export async function deliver(ws: Parameters<typeof sendEmail>[0], c: Contact, m: Message) {
  if (m.channel === "email") return sendEmail(ws, c, render(m.subject ?? "", c), render(m.body ?? "", c));
  if (m.channel === "sms") return sendSms(ws, c, `${render(m.body ?? "", c)}\nReply STOP to opt out`, "sms");
  const vars = (m.body ?? "").split("\n").map((v) => render(v.trim(), c)).filter(Boolean);
  return sendWhatsAppTemplate(ws, c, m.wa_template ?? "", vars, m.wa_lang || "en_GB");
}
