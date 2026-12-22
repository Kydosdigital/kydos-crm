import { supabaseAdmin } from "./supabase/admin";
import { audience, deliver, CAP, type Channel } from "./campaign";
import { logActivity } from "./log";

/** Legacy scheduled sends are bounded and fail closed, rather than silently
 * dropping part of an audience. A partial/uncertain result is not marked sent. */
export async function processScheduledSends() {
  const db = supabaseAdmin();
  const { data: due,error: dueError } = await db.from("scheduled_sends").select("*").eq("status","scheduled").lte("send_at",new Date().toISOString()).limit(3);
  if (dueError) throw new Error("Scheduled campaign lookup failed.");
  let total=0;
  for (const s of due ?? []) {
    const { data:claimed,error:claimError }=await db.from("scheduled_sends").update({status:"sending"}).eq("workspace_id",s.workspace_id).eq("id",s.id).eq("status","scheduled").select("id");
    if (claimError) throw new Error("Scheduled campaign claim failed.");
    if (!claimed?.length) continue;
    let sent=0;
    let attempted=false;
    try {
      const {data:ws,error:workspaceError}=await db.from("workspaces").select("*").eq("id",s.workspace_id).single();
      if (workspaceError || !ws) throw new Error("Workspace unavailable.");
      const {data:d,error:draftError}=await db.from("marketing_campaign_drafts").select("id,status,delivery_kind,delivery_id,channel,source_tag,list_id,list_filter,subject,body,wa_template,wa_lang").eq("workspace_id",ws.id).eq("id",s.marketing_draft_id??"00000000-0000-0000-0000-000000000000").maybeSingle();
      if(draftError||!d||d.status!=="released"||d.delivery_kind!=="legacy"||d.delivery_id!==s.id||d.channel!==s.channel||d.source_tag!==s.tag||d.list_id!==s.list_id||d.subject!==s.subject||d.body!==s.body||d.wa_template!==s.wa_template||d.wa_lang!==s.wa_lang)throw new Error("Schedule lacks a matching approved campaign release");
      if(d.list_id){const {data:l,error:listError}=await db.from("smart_lists").select("filter").eq("workspace_id",ws.id).eq("id",d.list_id).maybeSingle();if(listError||!l||JSON.stringify(l.filter)!==JSON.stringify(d.list_filter))throw new Error("Approved audience changed");}
      const ch=(s.channel ?? "email") as Channel;
      const {emailPilotConfigured}=await import("./emailCampaignPilot");
      if(ch==="whatsapp"&&(await import("./whatsappCampaignQueue")).whatsappQueueConfigured(ws.id))throw new Error("Legacy WhatsApp schedule requires review and recreation in the durable queue.");
      if (ch==="email" && emailPilotConfigured(ws.id)) {
        throw new Error("Legacy email schedule requires review and recreation in the queue pilot.");
      }
      const selection=await audience(ws.id,{tag:s.tag,listId:s.list_id},ch);
      if (!selection.total || selection.total>CAP[ch]) throw new Error("Audience is empty or exceeds the safe legacy limit.");
      let quotaReached=false;
      for (const c of selection.people) {
        attempted=true;
        const result=await deliver(ws,c,{channel:ch,subject:s.subject,body:s.body,wa_template:s.wa_template,wa_lang:s.wa_lang},"live",{draftId:d.id});
        if(result.ok)sent++;
        else if(["rate_limited","rate_limited_daily"].includes(result.error)){quotaReached=true;break;}
      }
      const all=sent===selection.total;
      const {error:finalError}=await db.from("scheduled_sends").update({status:all?"sent":"failed",sent_count:sent,last_error:all?null:quotaReached?"Sending limit reached. Remaining recipients were not sent. Review accepted recipients before recreating a campaign.":"Some provider outcomes failed or are unknown; review before resending."}).eq("workspace_id",s.workspace_id).eq("id",s.id).eq("status","sending");
      if (finalError) throw new Error("Campaign outcome could not be recorded.");
      await logActivity(ws.id,"scheduler",all?"scheduled broadcast accepted":"scheduled broadcast requires review","broadcast",s.id,`${sent} of ${selection.total} accepted`);
    } catch {
      const {error}=await db.from("scheduled_sends").update({status:attempted?"failed":"blocked",sent_count:sent,last_error:attempted?"Partial or uncertain provider outcome; review before resending.":"Audience or schedule could not be safely evaluated. No recipients dispatched."}).eq("workspace_id",s.workspace_id).eq("id",s.id).eq("status","sending");
      if (error) console.error("Scheduled campaign reconciliation required",s.id);
    }
    total+=sent;
  }
  return total;
}

/** Atomic, tenant-scoped, bounded date enrolment. No legacy fallback. */
export async function processDateTriggers() {
  const {data,error}=await supabaseAdmin().rpc("process_due_date_triggers");
  if (error || !Array.isArray(data)) throw new Error("Date-trigger scheduler could not be verified.");
  let n=0;
  for (const row of data) {
    if (row.failed) console.error("Date-trigger enrolment needs review",row.automation_id);
    else n+=Number(row.enrolled);
  }
  return n;
}
