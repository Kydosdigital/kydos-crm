import { supabaseAdmin } from "./supabase/admin";
import { render, sendEmail } from "./messaging";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function emailPilotWorkspace() {
  const workspace = process.env.EMAIL_CAMPAIGN_PILOT_WORKSPACE_ID;
  return process.env.EMAIL_CAMPAIGN_PILOT_MODE === "enabled" && workspace && UUID.test(workspace) ? workspace : null;
}
export function emailPilotConfigured(workspaceId: string) {
  return UUID.test(workspaceId) && process.env.EMAIL_CAMPAIGN_PILOT_WORKSPACE_ID === workspaceId;
}
export function emailPilotEnabled(workspaceId: string) {
  return emailPilotWorkspace() === workspaceId;
}
function checked<T extends {error: {message?: string} | null}>(value: T): T {
  if (value.error) throw new Error("Email campaign database operation failed.");
  return value;
}
export type PilotSummary = { id: string; subject: string; source_tag: string; due_at: string | null; created_at: string; batch_status: string; dispatch_error: string | null; queued: number; sending: number; sent: number; failed: number; unknown: number; excluded: number };

export async function enqueueEmailPilot(workspace: string, request: {key: string; tag?: string | null; listId?: string | null; subject: string; body: string; dueAt: string | null}) {
  if (!emailPilotEnabled(workspace) || !UUID.test(request.key)) throw new Error("Email campaign pilot is unavailable or the request key is invalid.");
  if (Boolean(request.tag) === Boolean(request.listId) || (request.listId && !UUID.test(request.listId))) throw new Error("Choose exactly one valid audience.");
  const payload = {p_workspace:workspace,p_key:request.key,p_subject:request.subject,p_body:request.body,p_due_at:request.dueAt};
  const {data}=checked(await supabaseAdmin().rpc(request.listId ? "enqueue_pilot_email_list_campaign" : "enqueue_pilot_email_campaign",
    request.listId ? {...payload,p_list:request.listId} : {...payload,p_tag:request.tag}));
  if (typeof data !== "string" || !UUID.test(data)) throw new Error("Email campaign queue request did not return an ID.");
  return data;
}
export async function previewEmailPilotList(workspace: string, listId: string): Promise<number> {
  if (!emailPilotEnabled(workspace) || !UUID.test(listId)) throw new Error("Smart-list preview unavailable.");
  const {data}=checked(await supabaseAdmin().rpc("preview_pilot_email_list",{p_workspace:workspace,p_list:listId}));
  if (!Number.isInteger(data) || data<0 || data>10000) throw new Error("Smart-list preview unavailable.");
  return data;
}
export async function listEmailPilot(workspace: string): Promise<PilotSummary[]> {
  if (!emailPilotConfigured(workspace)) return [];
  const {data} = checked(await supabaseAdmin().rpc("list_pilot_email_campaigns", { p_workspace: workspace }));
  return (data ?? []) as PilotSummary[];
}
// Emergency cancellation is available for the configured pilot workspace even
// when dispatch has been disabled. Never allow arbitrary workspace IDs.
export async function cancelEmailPilot(workspace: string, batch: string) {
  if (workspace !== process.env.EMAIL_CAMPAIGN_PILOT_WORKSPACE_ID || !UUID.test(workspace) || !UUID.test(batch)) throw new Error("Campaign is not available in this workspace.");
  const {data} = checked(await supabaseAdmin().rpc("cancel_pilot_email_campaign", { p_workspace: workspace, p_batch: batch }));
  if (data !== true) throw new Error("Campaign not found or already cancelled.");
}

type Claim = { id: string; batch_id: string; workspace_id: string; contact_id: string | null; destination_key: string | null; claim_token: string | null };
type Outcome = "sent" | "failed" | "excluded" | "unknown";

/** One bounded sweep, never replays an ambiguous outcome. No scheduler installed by this PR. */
export async function processEmailPilot(limit = 5) {
  const workspace = emailPilotWorkspace();
  if (!workspace) return {enabled:false,processed:0,quarantined:0};
  const db = supabaseAdmin();
  const {data: quarantined} = checked(await db.rpc("quarantine_pilot_email_claims", {p_workspace:workspace}));
  checked(await db.rpc("prepare_due_pilot_email_campaign", {p_workspace:workspace}));
  const {data: ws} = checked(await db.from("workspaces").select("*").eq("id",workspace).single());
  if (!ws) throw new Error("Pilot workspace is unavailable.");
  const deadline = Date.now() + 15_000;
  let processed = 0;
  for (let i=0;i<Math.min(5,Math.max(0,Math.floor(limit))) && Date.now()<deadline;i++) {
    if (emailPilotWorkspace() !== workspace) break;
    const {data} = checked(await db.rpc("claim_pilot_email_recipient", {p_workspace:workspace}));
    const claim = (data ?? [])[0] as Claim | undefined;
    if (!claim) break;
    if (claim.workspace_id !== workspace || !claim.claim_token) throw new Error("Invalid pilot claim.");
    const releasePaused=async()=>{const {data}=checked(await db.rpc("release_paused_campaign_claim",{p_workspace:workspace,p_recipient:claim.id,p_token:claim.claim_token,p_channel:"email"}));if(data!==true)throw Error("Paused campaign claim lost");};
    let outcome: Outcome = "failed";
    let providerId: string | null = null;
    let providerAttempted = false;
    try {
      const [batchResult,contactResult] = await Promise.all([
        db.from("campaign_batches").select("dispatch_key,dispatch_subject,dispatch_body,status").eq("id",claim.batch_id).eq("workspace_id",workspace).maybeSingle(),
        claim.contact_id ? db.from("contacts").select("*").eq("id",claim.contact_id).eq("workspace_id",workspace).maybeSingle() : Promise.resolve({data:null,error:null}),
      ]);
      const {data:batch}=checked(batchResult);
      const {data:contact}=checked(contactResult);
      const {data:preflight}=checked(await db.rpc("preflight_pilot_email_recipient", {p_workspace:workspace,p_recipient:claim.id,p_token:claim.claim_token}));
      if(preflight==="paused"){await releasePaused();break;}
      if (preflight === "lost") continue; // cancelled, expired or ownership lost
      if (preflight !== "ready" && preflight !== "excluded") throw new Error("Invalid campaign preflight result.");
      if (preflight === "excluded" || !contact || !claim.destination_key || contact.email_opt_out || String(contact.email ?? "").trim().toLowerCase() !== claim.destination_key) outcome="excluded";
      else if (!batch || !batch.dispatch_key || batch.status !== "prepared" || !batch.dispatch_subject || !batch.dispatch_body || !emailPilotEnabled(workspace)) outcome="failed";
      else {
        const recipient = {...contact,email:String(contact.email).trim()};
        // Strict message logging before touching the provider. Only a confirmed
        // provider receipt permits the recipient to be marked sent.
        providerAttempted = true;
        const sent = await sendEmail(ws,recipient,render(batch.dispatch_subject,recipient),render(batch.dispatch_body,recipient), {requireReceipt:true,marketingMode:"live",campaign:{draftId:batch.dispatch_key}});
        if(!sent.ok&&sent.error==="campaign_paused"){await releasePaused();break;}
        if(!sent.ok&&["rate_limited","rate_limited_daily"].includes(sent.error)){
          const {data:deferred}=checked(await db.rpc("defer_pilot_email_recipient",{p_workspace:workspace,p_recipient:claim.id,p_token:claim.claim_token,p_daily:sent.error==="rate_limited_daily"}));
          if(deferred!==true)throw new Error("Quota deferral claim lost");
          break;
        }
        if (sent.ok && sent.providerId) { outcome="sent";providerId=sent.providerId; }
        else if (!sent.ok && sent.error === "blocked") outcome="excluded";
        else if (!sent.ok && ["no sender","message record unavailable"].includes(sent.error)) outcome="failed";
        else outcome="unknown";
      }
    } catch {
      outcome = providerAttempted ? "unknown" : "failed";
    }
    // If completion fails, do not retry the provider. The lease remains held
    // until the next quarantine sweep. Do not claim the same row again.
    try {
      const {data:finished} = checked(await db.rpc("finish_pilot_email_recipient", {
        p_workspace:workspace,p_recipient:claim.id,p_token:claim.claim_token,p_result:outcome,p_provider_id:providerId,
      }));
      if (finished !== true) console.error("Email pilot claim no longer owned",claim.id);
      else processed++;
    } catch {
      console.error("Email pilot receipt unavailable; manual reconciliation required",claim.id);
    }
  }
  return {enabled:true,processed,quarantined:Number(quarantined ?? 0)};
}
