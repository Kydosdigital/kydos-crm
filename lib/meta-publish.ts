import "server-only";
import {metaConfig,openToken,type MetaConfig} from "@/lib/meta-connection";
import {supabaseAdmin} from "@/lib/supabase/admin";

export const publishingConfig=()=>process.env.META_PUBLISHING_EXECUTION_ENABLED==="true"?metaConfig():null;
type Input={platform:"facebook"|"instagram";external_id:string;encrypted_token:string;caption:string;object_path:string|null;container_id:string|null;attempts:number};
type Outcome="succeeded"|"failed"|"unknown"|"waiting";
type Claim={job_id:string;token:string};
const idPattern=/^[0-9_]+$/;
async function graph(c:MetaConfig,path:string,token:string,params?:Record<string,string>){
 if(!/^[0-9]+(?:\/[a-z_]+)?$/.test(path))throw new Error("Invalid destination");
 const u=new URL("https://graph.facebook.com/"+c.version+"/"+path);
 if(!params)u.searchParams.set("fields","status_code");
 const r=await fetch(u,{method:params?"POST":"GET",headers:{Authorization:"Bearer "+token,...(params?{"Content-Type":"application/x-www-form-urlencoded"}:{})},body:params?new URLSearchParams(params):undefined,cache:"no-store",redirect:"error",signal:AbortSignal.timeout(10000)});
 if(!r.ok)throw new Error("Meta refused request");
 const data=await r.json();
 if(data?.error)throw new Error("Meta refused request");
 return data as {id?:string;post_id?:string;status_code?:string};
}

export async function processMetaPublishing(post?:string){
 const config=publishingConfig();
 if(!config)return {mode:"disabled"};
 return executeMetaJob(config,supabaseAdmin(),post);
}
export async function executeMetaJob(config:MetaConfig,db:ReturnType<typeof supabaseAdmin>,post?:string){
 const workspace=config.workspace;
 const {data,error}=await db.rpc("claim_meta_publish",{p_workspace:workspace,p_post:post??null});
 if(error)throw new Error("Could not claim publication");
 const claim=(data??[])[0] as Claim|undefined;
 if(!claim)return {mode:"enabled",processed:0};
 const args={p_workspace:workspace,p_job:claim.job_id,p_token:claim.token};
 let status:Outcome="failed",providerId:string|null=null,publicAttempted=false;
 const read=async()=>{
  const {data:rows,error:err}=await db.rpc("inspect_meta_publish",args);
  if(err||rows?.length!==1)throw new Error("Claim is no longer eligible");
  return rows[0] as Input;
 };
 try{
  const input=await read();
  const {platform,external_id:destination,caption}=input;
  if(!/^\d+$/.test(destination)||!caption||caption.length>2200)throw new Error("Invalid input");
  const token=openToken(config.key,workspace,platform,destination,input.encrypted_token);
  let imageUrl:string|undefined;
  if(input.object_path){
   if(!input.object_path.startsWith(workspace+"/"))throw new Error("Invalid media path");
   const {data:signed,error:signError}=await db.storage.from("crm-media").createSignedUrl(input.object_path,1800);
   if(signError||!signed?.signedUrl)throw new Error("Media not available");
   imageUrl=signed.signedUrl;
  }
  // Recheck immediately before the external write; an admin may have disconnected
  // or cancelled the claim after the initial read. Never retry a public write.
  const recheck=async()=>{
   const latest=await read();
   if(latest.encrypted_token!==input.encrypted_token||latest.external_id!==destination||latest.caption!==caption||latest.object_path!==input.object_path)throw new Error("Claim changed");
  };
  if(platform==="facebook"){
   await recheck();publicAttempted=true;
   const result=await graph(config,destination+(imageUrl?"/photos":"/feed"),token,imageUrl?{url:imageUrl,caption,published:"true"}:{message:caption});
   // Photo upload ID alone is not proof of public post creation.
   providerId=(imageUrl?result.post_id:result.id)??null;
   status=providerId&&idPattern.test(providerId)?"succeeded":"unknown";
  }else if(platform==="instagram"&&imageUrl){
   let container=input.container_id;
   if(!container){
    await recheck();
    const result=await graph(config,destination+"/media",token,{image_url:imageUrl,caption});
    if(!result.id||!/^\d+$/.test(result.id))throw new Error("No container ID");
    container=result.id;
    const {data:stored,error:storeError}=await db.rpc("store_meta_container",{...args,p_container:container});
    if(storeError||stored!==true)throw new Error("Container not committed");
   }
   const confirmation=await graph(config,container,token);
   if(confirmation.status_code==="IN_PROGRESS")status=input.attempts<6?"waiting":"failed";
   else if(confirmation.status_code==="FINISHED"){
    await recheck();publicAttempted=true;
    const result=await graph(config,destination+"/media_publish",token,{creation_id:container});
    providerId=result.id??null;
    status=providerId&&idPattern.test(providerId)?"succeeded":"unknown";
   }else status="failed";
  }
 }catch{
  // A failed/timeout response to a public write is ambiguous, not retryable.
  status=publicAttempted?"unknown":"failed";
 }
 const {data:finished,error:finishError}=await db.rpc("finish_meta_publish",{...args,p_status:status,p_provider_id:status==="succeeded"?providerId:null});
 if(finishError||finished!==true)throw new Error("Publication outcome not recorded; reconcile provider");
 return {mode:"enabled",processed:1,status};
}
