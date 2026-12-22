import { supabaseAdmin } from "./supabase/admin";
import { sendEmail, sendSms, render } from "./messaging";
import { sendWhatsAppTemplate } from "./whatsapp";
import {eligibleMarketingContacts,type MarketingMode,type CampaignAttribution} from "./marketingProtection";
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
    const eligible = await eligibleMarketingContacts(wsId,people);
    const ok = eligible.filter(c => channel === "email" ? c.email?.trim() && !c.email_opt_out : c.phone?.trim() && !(channel==='whatsapp'?(c.whatsapp_opt_out??c.sms_opt_out):c.sms_opt_out));
    return {total:ok.length,people:ok.length <= CAP[channel] ? ok : []};
  }
  if (!a.tag) throw new Error("Select a campaign audience.");
  const {data,error}=await db.rpc("marketing_tag_audience",{p_workspace:wsId,p_tag:a.tag,p_channel:channel,p_cap:CAP[channel]});
  if(error||!data||!Number.isInteger(data.total)||data.total<0||!Array.isArray(data.people)||(data.total<=CAP[channel]&&data.people.length!==data.total))throw new Error("Campaign audience could not be completely evaluated.");
  return {total:data.total as number,people:data.people as Contact[]};
}

export type Message = { channel: Channel; subject?: string | null; body?: string | null; wa_template?: string | null; wa_lang?: string | null };

/** Sends one campaign message to one contact. SMS gets an opt-out line; WhatsApp must be an approved template, whose variables come from the body (one per line). */
export async function deliver(ws: Parameters<typeof sendEmail>[0], c: Contact, m: Message, mode:MarketingMode="live",campaign?:CampaignAttribution) {
  if (m.channel === "email") return sendEmail(ws, c, render(m.subject ?? "", c), render(m.body ?? "", c),{requireReceipt:true,marketingMode:mode,campaign});
  if (m.channel === "sms") return sendSms(ws, c, `${render(m.body ?? "", c)}\nReply STOP to opt out`, "sms",mode,campaign);
  const vars = (m.body ?? "").split("\n").map((v) => render(v.trim(), c)).filter(Boolean);
  return sendWhatsAppTemplate(ws, c, m.wa_template ?? "", vars, m.wa_lang || "en_GB",undefined,mode,campaign);
}
