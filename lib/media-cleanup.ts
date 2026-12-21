import "server-only";
import { supabaseAdmin } from "./supabase/admin";

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Reservation={asset_id:string;object_path:string;token:string};

/** Off by default, report-only or explicitly enabled for one workspace. */
export async function mediaCleanup() {
 const mode=process.env.MEDIA_CLEANUP_MODE;
 if(mode!=="report"&&mode!=="apply") return {mode:"disabled"};
 const workspace=process.env.MEDIA_CLEANUP_WORKSPACE_ID;
 if(!workspace||!uuid.test(workspace)) throw new Error("Media cleanup requires a configured workspace");
 const db=supabaseAdmin();
 if(mode==="report"){
  const {data,error}=await db.rpc("media_cleanup_preview",{p_workspace:workspace});
  if(error) throw new Error("Media cleanup report unavailable");
  return {mode,counts:data??[]};
 }
 const {data,error}=await db.rpc("media_cleanup_claim",{p_workspace:workspace,p_limit:10});
 if(error) throw new Error("Media cleanup claim failed");
 const counts={claimed:0,removed:0,retained:0,missing:0,held:0,failed:0};
 for(const row of (data??[]) as Reservation[]){
  counts.claimed++;
  try{
   if(!uuid.test(row.asset_id)||!uuid.test(row.token)||row.object_path!==workspace+"/"+row.asset_id) throw new Error("Invalid reservation");
   const args={p_workspace:workspace,p_asset:row.asset_id,p_token:row.token};
   const {data:decision,error:inspectError}=await db.rpc("media_cleanup_inspect",args);
   if(inspectError||!["remove","retain","missing","hold"].includes(decision)) throw new Error("Unverified reservation");
   if(decision==="remove"){
    // Only known-invalid immutable objects are removed, through the Storage API.
    const {error:removeError}=await db.storage.from("crm-media").remove([row.object_path]);
    if(removeError) throw new Error("Storage remove failed");
   }
   const {data:finished,error:finishError}=await db.rpc("media_cleanup_finish",args);
   if(finishError||finished!==true) throw new Error("Reconciliation incomplete");
   if(decision==="remove") counts.removed++;
   else if(decision==="retain") counts.retained++;
   else if(decision==="missing") counts.missing++;
   else counts.held++;
  }catch{
   // No path, token or provider error in the response. The lease expires for retry.
   counts.failed++;
  }
 }
 return {mode,counts};
}
