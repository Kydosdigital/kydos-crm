import {supabaseAdmin} from "./supabase/admin";
type Worker="automations"|"email_campaign"|"whatsapp_campaign";
type Result="ok"|"degraded"|"paused"|"failed";
/** Reporting cannot change a dispatch outcome nor cause a retry. */
export async function recordMarketingWorkerResult(worker:Worker,startedAt:string,result:Result){
 try{
  const {error}=await supabaseAdmin().rpc("record_marketing_worker_result",{p_worker:worker,p_started:startedAt,p_result:result});
  if(error)console.error("Marketing worker heartbeat unavailable",worker);
 }catch{console.error("Marketing worker heartbeat unavailable",worker);}
}
