import { supabaseAdmin } from "./supabase/admin";

// Integrates KD-195 (#4) and extends the catalogue for the combined CRM release.
// Provider credentials, transient OAuth state and public link secrets are excluded.
const TABLES = [
  "activity_log","agent_drafts","automation_runs","automation_steps","automations","bookings",
  "call_logs","contacts","content_posts","custom_fields","email_templates","hosted_forms","invoices","payments","recurring_invoices","products","billing_settings",
  "knowledge_items","message_events","messages","notes","opportunities","pipelines","proposals","retainers",
  "scheduled_sends","smart_lists","snippets","stages","tasks","tracking_numbers","workspace_members",
  "campaign_batches","campaign_batch_recipients","media_folders","media_assets","social_accounts",
  "post_media","post_destinations","publishing_jobs",
  "marketing_action_links","marketing_action_redemptions","workspace_notifications","marketing_suppressions","marketing_policy_audit",
  "marketing_campaign_drafts","marketing_campaign_series","marketing_booking_attributions","marketing_rate_limits","marketing_dispatch_reservations","marketing_reply_events","marketing_campaign_tests",
  "whatsapp_campaign_batches","whatsapp_campaign_recipients","marketing_email_engagement_events","calcom_booking_events","booking_email_settings","booking_email_jobs",
] as const;
const EXCLUDED=["mail_connections","calendar_shares","meta_connect_sessions","meta_connect_candidates","social_account_credentials","meta_deletion_receipts","stripe_events","marketing_worker_health"];
const PAGE_SIZE=1000;
const MAX_ROWS=100000;
const REDACTED=["token","claim_token","dispatch_token","cleanup_token"];

async function readTable(wsId:string,table:(typeof TABLES)[number]) {
  const db=supabaseAdmin();
  const keys=table==="booking_email_settings"?["workspace_id"]:table==="workspace_members"?["user_id"]:table==="post_media"?["post_id","asset_id"]:
    table==="marketing_action_redemptions"?["link_id","contact_id"]:table==="marketing_suppressions"?["destination_type","destination_key"]:
    table==="marketing_rate_limits"?["channel"]:table==="marketing_reply_events"||table==="marketing_dispatch_reservations"?["message_id"]:["id"];
  const rows:Record<string,unknown>[]=[];
  const seen=new Set<string>();
  let expected:number|null=null;
  for (;;) {
    let q=db.from(table).select("*",{count:"exact"}).eq("workspace_id",wsId);
    for(const key of keys) q=q.order(key,{ascending:true});
    const {data,error,count}=await q.range(rows.length,rows.length+PAGE_SIZE-1);
    if(error || !Array.isArray(data) || count===null || count>MAX_ROWS || (expected!==null && count!==expected)) throw new Error("Backup could not completely read "+table);
    expected=count;
    for(const row of data) {
      if(row.workspace_id!==wsId || keys.some(k=>row[k]===null || row[k]===undefined)) throw new Error("Backup scope or key mismatch: "+table);
      const unique=JSON.stringify(keys.map(k=>row[k]));
      if(seen.has(unique)) throw new Error("Backup duplicate page: "+table);
      seen.add(unique);
      const safe={...row};
      for(const key of REDACTED) delete safe[key];
      rows.push(safe);
    }
    if(rows.length===expected) return rows;
    if(rows.length>expected || data.length===0) throw new Error("Backup incomplete: "+table);
  }
}

/** Non-atomic logical archive, not a database snapshot. Restore requires a supervised
 * identity and state reconciliation; provider credentials and Storage bytes are separate. */
export async function exportWorkspace(wsId:string) {
  const db=supabaseAdmin();
  const {data:workspace,error}=await db.from("workspaces").select("*").eq("id",wsId).single();
  if(error || !workspace || workspace.id!==wsId) throw new Error("Backup workspace unavailable.");
  const out:Record<string,unknown>={format_version:4,exported_at:new Date().toISOString(),workspace,excluded_tables:EXCLUDED,
    redacted_fields:REDACTED,storage_objects_included:false,atomic_snapshot:false,restore_requires_reconciliation:true};
  for(const table of TABLES) out[table]=await readTable(wsId,table);
  return out;
}

export async function nightlyBackupIfDue() {
  const db=supabaseAdmin();
  const hour=Number(new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",hour:"numeric",hour12:false}).format(new Date()));
  if(hour<2 || hour>5) return 0;
  const day=new Date().toLocaleDateString("en-CA",{timeZone:"Europe/London"});
  const wss:{id:string;slug:string}[]=[];
  const seen=new Set<string>();
  let total:number|null=null;
  for (;;) {
    const {data,error,count}=await db.from("workspaces").select("id,slug",{count:"exact"}).order("id",{ascending:true}).range(wss.length,wss.length+PAGE_SIZE-1);
    if(error || !Array.isArray(data) || count===null || count>10000 || (total!==null && count!==total)) throw new Error("Backup workspace lookup incomplete.");
    total=count;
    for(const w of data) {if(seen.has(w.id)) throw new Error("Duplicate backup workspace page.");seen.add(w.id);wss.push(w);}
    if(wss.length===total) break;
    if(wss.length>total || !data.length) throw new Error("Backup workspace lookup incomplete.");
  }
  let n=0;
  for(const w of wss) {
    try {
      const path=`${w.slug}/${day}.json`;
      const bucket=db.storage.from("backups");
      const {data:existing,error:listError}=await bucket.list(w.slug,{search:`${day}.json`,limit:10});
      if(listError) throw new Error("Backup listing unavailable.");
      if(existing?.some(f=>f.name===`${day}.json`)) continue;
      const body=JSON.stringify(await exportWorkspace(w.id));
      const up=await bucket.upload(path,new Blob([body],{type:"application/json"}),{upsert:false});
      if(up.error) throw new Error("Backup upload not confirmed.");
      n++;
      const {data:all,error:retentionError}=await bucket.list(w.slug,{limit:100,sortBy:{column:"name",order:"desc"}});
      if(retentionError) throw new Error("Backup retention listing unavailable.");
      const old=(all??[]).filter(f=>/^\d{4}-\d{2}-\d{2}\.json$/.test(f.name)).slice(14).map(f=>`${w.slug}/${f.name}`);
      if(old.length) {const {error:removeError}=await bucket.remove(old);if(removeError) throw new Error("Backup retention was not confirmed.");}
    } catch {console.error("Workspace backup or retention requires review",w.id);}
  }
  return n;
}
