import { supabaseAdmin } from "./supabase/admin";
import { audience, deliver, CAP, type Channel } from "./campaign";
import { fireTrigger } from "./automation";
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
      const ch=(s.channel ?? "email") as Channel;
      const {emailPilotConfigured}=await import("./emailCampaignPilot");
      if (ch==="email" && s.tag && !s.list_id && emailPilotConfigured(ws.id)) {
        throw new Error("Legacy tagged email schedule requires review and recreation in the queue pilot.");
      }
      const selection=await audience(ws.id,{tag:s.tag,listId:s.list_id},ch);
      if (!selection.total || selection.total>CAP[ch]) throw new Error("Audience is empty or exceeds the safe legacy limit.");
      for (const c of selection.people) {
        attempted=true;
        if ((await deliver(ws,c,{channel:ch,subject:s.subject,body:s.body,wa_template:s.wa_template,wa_lang:s.wa_lang})).ok) sent++;
      }
      const all=sent===selection.total;
      const {error:finalError}=await db.from("scheduled_sends").update({status:all?"sent":"failed",sent_count:sent,last_error:all?null:"Some provider outcomes failed or are unknown; review before resending."}).eq("workspace_id",s.workspace_id).eq("id",s.id).eq("status","sending");
      if (finalError) throw new Error("Campaign outcome could not be recorded.");
      if (all && s.repeat && s.repeat!=="none") {
        const next=new Date(s.send_at);
        if (s.repeat==="weekly") next.setUTCDate(next.getUTCDate()+7);
        else if (s.repeat==="fortnightly") next.setUTCDate(next.getUTCDate()+14);
        else next.setUTCMonth(next.getUTCMonth()+1);
        const { id:_id,created_at:_c,status:_s,sent_count:_n,last_error:_e,...rest }=s;
        const {error}=await db.from("scheduled_sends").insert({...rest,send_at:next.toISOString(),status:"scheduled",sent_count:0});
        if (error) console.error("Next campaign recurrence not created",s.id);
      }
      await logActivity(ws.id,"scheduler",all?"scheduled broadcast accepted":"scheduled broadcast requires review","broadcast",s.id,`${sent} of ${selection.total} accepted`);
    } catch {
      const {error}=await db.from("scheduled_sends").update({status:attempted?"failed":"blocked",sent_count:sent,last_error:attempted?"Partial or uncertain provider outcome; review before resending.":"Audience or schedule could not be safely evaluated. No recipients dispatched."}).eq("workspace_id",s.workspace_id).eq("id",s.id).eq("status","sending");
      if (error) console.error("Scheduled campaign reconciliation required",s.id);
    }
    total+=sent;
  }
  return total;
}

/**
 * Date triggers. An automation with trigger "date_reached" and config {"field":"renewal_date","offset_days":-7}
 * enrols each contact once their custom date field plus the offset is today (checked once a day, from 08:00 London).
 * Use field "birthday" or any custom date field; recurring yearly if config.yearly is "1".
 */
export async function processDateTriggers() {
  const db = supabaseAdmin();
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const hour = Number(new Date().toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }));
  if (hour < 8) return 0;
  const { data: autos } = await db.from("automations").select("id,workspace_id,trigger_config,last_date_check").eq("trigger_type", "date_reached").eq("active", true);
  let n = 0;
  for (const a of autos ?? []) {
    if (a.last_date_check === today) continue;
    await db.from("automations").update({ last_date_check: today }).eq("id", a.id);
    const cfg = (a.trigger_config ?? {}) as { field?: string; offset_days?: string | number; yearly?: string };
    if (!cfg.field) continue;
    const off = Number(cfg.offset_days) || 0;
    const { data: people } = await db.from("contacts").select("id,custom").eq("workspace_id", a.workspace_id);
    for (const c of people ?? []) {
      const raw = String((c.custom ?? {})[cfg.field] ?? "");
      if (!/^\d{4}-\d{2}-\d{2}/.test(raw)) continue;
      const d = new Date(raw.slice(0, 10) + "T00:00:00Z");
      d.setUTCDate(d.getUTCDate() + off);
      const hit = cfg.yearly === "1" ? d.toISOString().slice(5, 10) === today.slice(5, 10) : d.toISOString().slice(0, 10) === today;
      if (hit) { await fireTrigger(a.workspace_id, c.id, { type: "date_reached" }); n++; }
    }
  }
  return n;
}
