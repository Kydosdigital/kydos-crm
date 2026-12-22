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
  const processed = await processDueRuns();
  const scheduled = await processScheduledSends();
  const dates = await processDateTriggers();
  const backup = await nightlyBackupIfDue();
  const synced = await syncAllInboxes();
  const reports = await weeklyReportIfDue();
  const billing = await runBilling().catch((e) => { console.error("billing run", e); return "failed"; });
  const digest = await dailyDigestIfDue();
  const agent = await agentSweep(); // no-op until ANTHROPIC_API_KEY is set and a workspace agent_mode is on
  return Response.json({ processed, scheduled, dates, backup, synced, reports, billing, digest, agent });
}
