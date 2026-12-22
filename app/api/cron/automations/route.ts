import { supabaseAdmin } from "@/lib/supabase/admin";
import { processDueRuns } from "@/lib/automation";
import { syncAllInboxes } from "@/lib/outlook";
import { agentSweep } from "@/lib/agent";
import { weeklyReportIfDue } from "@/lib/report";
import { processScheduledSends, processDateTriggers } from "@/lib/scheduled";
import { nightlyBackupIfDue } from "@/lib/backup";
import { dailyDigestIfDue } from "@/lib/digest";

export const maxDuration = 60;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("Unauthorized", { status: 401 });
  }
  const {data:replyEvents,error:replyError}=await supabaseAdmin().rpc("process_marketing_reply_events",{p_limit:50});
  if(replyError) console.error("Pending reply processing unavailable");
  const {data:engagementEvents,error:engagementError}=await supabaseAdmin().rpc("process_marketing_email_engagement",{p_limit:50});
  if(engagementError)console.error("Pending email engagement processing unavailable");
  const processed = await processDueRuns();
  const scheduled = await processScheduledSends();
  const dates = await processDateTriggers();
  const backup = await nightlyBackupIfDue();
  const synced = await syncAllInboxes();
  const reports = await weeklyReportIfDue();
  const digest = await dailyDigestIfDue();
  const agent = await agentSweep(); // no-op until ANTHROPIC_API_KEY is set and a workspace agent_mode is on
  return Response.json({ engagementEvents:engagementError?null:engagementEvents, replyEvents:replyError ? null : replyEvents, processed, scheduled, dates, backup, synced, reports, digest, agent });
}

