import { supabaseAdmin } from "./supabase/admin";
/** All new run creation goes through the same database transaction and lock. */
export async function enrolAutomationOnce(workspaceId: string, automationId: string, contactId: string, context: Record<string,unknown> = {}, dailyDedupe=false) {
  const {data,error}=await supabaseAdmin().rpc("enrol_automation_once",{p_workspace:workspaceId,p_automation:automationId,p_contact:contactId,p_context:context,p_daily_dedupe:dailyDedupe});
  const row=(data??[])[0] as {run_id?:string;created?:boolean}|undefined;
  if (error || !row?.run_id || typeof row.created!=="boolean") throw new Error("Automation enrolment could not be verified.");
  return {id:row.run_id,created:row.created};
}
