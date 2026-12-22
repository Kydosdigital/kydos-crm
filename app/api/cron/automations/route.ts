import {processBookingEmails} from "@/lib/bookingEmails";
import {recordMarketingWorkerResult} from "@/lib/marketingWorkerHealth";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { processDueRuns } from "@/lib/automation";
import { syncAllInboxes } from "@/lib/outlook";
import { agentSweep } from "@/lib/agent";
import { weeklyReportIfDue } from "@/lib/report";
import { processScheduledSends, processDateTriggers } from "@/lib/scheduled";
import { nightlyBackupIfDue } from "@/lib/backup";
import { dailyDigestIfDue } from "@/lib/digest";
import { runBilling } from "@/lib/accounting";

export const maxDuration = 60;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const startedAt=new Date().toISOString();
  const synced=await syncAllInboxes();
  const marketing=await (async()=>{
    try{
      const {data:replyEvents,error:replyError}=await supabaseAdmin().rpc("process_marketing_reply_events",{p_limit:50});
      const {data:engagementEvents,error:engagementError}=await supabaseAdmin().rpc("process_marketing_email_engagement",{p_limit:50});
      if(replyError||engagementError)console.error("Pending marketing event processing unavailable");
      const bookingEmails=await processBookingEmails().catch(()=>{console.error("Booking email queue unavailable");return {accepted:0,unknown:1,blocked:0,paused:false};});
      // Fail closed when Outlook has not fully synced; do not advance messages past an unread reply.
      const processed=synced.failed?0:await processDueRuns();
      const scheduled=synced.failed?0:await processScheduledSends();
      const dates=await processDateTriggers();
      const degraded=replyError||engagementError||Number(replyEvents?.failed??0)>0||Number(engagementEvents?.failed??0)>0||bookingEmails.unknown>0||synced.failed>0;
      await recordMarketingWorkerResult("automations",startedAt,degraded?"degraded":"ok");
      return {engagementEvents:engagementError?null:engagementEvents,replyEvents:replyError?null:replyEvents,processed,scheduled,dates,bookingEmails};
    }catch(error){await recordMarketingWorkerResult("automations",startedAt,"failed");throw error;}
  })();
  const backup = await nightlyBackupIfDue();
  const reports = await weeklyReportIfDue();
  const billing = await runBilling().catch((e) => { console.error("billing run", e); return "failed"; });
  const digest = await dailyDigestIfDue();
  const agent = await agentSweep(); // no-op until ANTHROPIC_API_KEY is set and a workspace agent_mode is on
  return Response.json({ ...marketing, backup, synced, reports, billing, digest, agent });
}

