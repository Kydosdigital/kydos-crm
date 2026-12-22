import {supabaseAdmin} from "./supabase/admin";
import {render} from "./messaging";
import {sendWhatsAppTemplate} from "./whatsapp";
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function whatsappQueueConfigured(workspace:string){return UUID.test(workspace)&&process.env.WHATSAPP_CAMPAIGN_WORKSPACE_ID===workspace;}
export function whatsappQueueEnabled(workspace:string){return whatsappQueueConfigured(workspace)&&process.env.WHATSAPP_CAMPAIGN_MODE==="enabled";}
function checked<T extends {error:{message?:string}|null}>(result:T):T{if(result.error)throw Error("WhatsApp campaign queue operation failed");return result;}
type Claim={id:string;batch_id:string;workspace_id:string;contact_id:string;destination:string;claim_token:string};
export type WhatsAppQueueSummary={id:string;subject:string;due_at:string;batch_status:string;last_error:string|null;queued:number;sending:number;sent:number;excluded:number;failed:number;unknown:number};
export async function listWhatsAppQueue(workspace:string):Promise<WhatsAppQueueSummary[]>{
 if(!whatsappQueueConfigured(workspace))return [];
 const {data}=checked(await supabaseAdmin().rpc("list_whatsapp_campaigns",{p_workspace:workspace}));return data??[];
}
export async function previewWhatsAppQueueList(workspace:string,listId:string){
 if(!whatsappQueueEnabled(workspace)||!UUID.test(listId))throw Error("WhatsApp list preview unavailable");
 const {data}=checked(await supabaseAdmin().rpc("preview_pilot_email_list",{p_workspace:workspace,p_list:listId}));
 if(!Number.isInteger(data)||data<0||data>10000)throw Error("WhatsApp list preview unavailable");
 return data as number;
}
export async function processWhatsAppQueue(limit=5){
 const workspace=process.env.WHATSAPP_CAMPAIGN_WORKSPACE_ID;
 if(!workspace||!whatsappQueueEnabled(workspace))return {enabled:false,processed:0,quarantined:0};
 const db=supabaseAdmin();
 const {data:quarantined}=checked(await db.rpc("quarantine_whatsapp_campaign_claims",{p_workspace:workspace}));
 checked(await db.rpc("prepare_due_whatsapp_campaign",{p_workspace:workspace}));
 const {data:ws}=checked(await db.from("workspaces").select("id").eq("id",workspace).single());
 if(!ws)throw Error("WhatsApp queue workspace unavailable");
 let processed=0;const deadline=Date.now()+15000;
 for(let i=0;i<Math.min(5,Math.max(0,Math.floor(limit)))&&Date.now()<deadline;i++){
  if(!whatsappQueueEnabled(workspace))break;
  const {data}=checked(await db.rpc("claim_whatsapp_campaign_recipient",{p_workspace:workspace}));
  const claim=(data??[])[0] as Claim|undefined;
  if(!claim)break;
  if(!claim.claim_token||claim.workspace_id!==workspace)throw Error("Invalid WhatsApp campaign claim");
  const releasePaused=async()=>{const {data}=checked(await db.rpc("release_paused_campaign_claim",{p_workspace:workspace,p_recipient:claim.id,p_token:claim.claim_token,p_channel:"whatsapp"}));if(data!==true)throw Error("Paused campaign claim lost");};
  let outcome="failed",providerId:string|null=null,attempted=false,daily=false;
  try{
   const [draftResult,contactResult]=await Promise.all([db.from("marketing_campaign_drafts").select("wa_template,wa_lang,body,channel,status,delivery_kind").eq("workspace_id",workspace).eq("id",claim.batch_id).maybeSingle(),db.from("contacts").select("*").eq("workspace_id",workspace).eq("id",claim.contact_id).maybeSingle()]);
   const {data:d}=checked(draftResult),{data:c}=checked(contactResult);
   const {data:preflight}=checked(await db.rpc("preflight_whatsapp_campaign_recipient",{p_workspace:workspace,p_recipient:claim.id,p_token:claim.claim_token}));
   if(preflight==="paused"){await releasePaused();break;}
   if(preflight==="lost")continue;
   if(preflight!=="ready"&&preflight!=="excluded")throw Error("Invalid WhatsApp preflight");
   if(preflight==="excluded"||!c||c.phone!==claim.destination||(c.whatsapp_opt_out??c.sms_opt_out))outcome="excluded";
   else if(d?.status==="released"&&d.channel==="whatsapp"&&d.delivery_kind==="whatsapp_queue"&&d.wa_template&&d.wa_lang&&whatsappQueueEnabled(workspace)){
    const vars=String(d.body??"").split("\n").map(v=>render(v.trim(),c)).filter(Boolean);
    attempted=true;
    const result=await sendWhatsAppTemplate(ws,c,d.wa_template,vars,d.wa_lang,undefined,"live",{draftId:claim.batch_id});
    if(!result.ok&&result.error==="campaign_paused"){await releasePaused();break;}
    if(result.ok&&result.providerId){outcome="sent";providerId=result.providerId;}
    else if(!result.ok&&["rate_limited","rate_limited_daily"].includes(result.error)){outcome="deferred";daily=result.error==="rate_limited_daily";}
    else if(!result.ok&&result.error==="blocked")outcome="excluded";
    else outcome="unknown";
   }
  }catch{outcome=attempted?"unknown":"failed";}
  try{
   const {data:finished}=checked(await db.rpc("finish_whatsapp_campaign_recipient",{p_workspace:workspace,p_recipient:claim.id,p_token:claim.claim_token,p_result:outcome,p_provider_id:providerId,p_daily:daily}));
   if(finished===true)processed++;else console.error("WhatsApp queue claim no longer owned",claim.id);
  }catch{console.error("WhatsApp campaign outcome requires review",claim.id);}
  if(outcome==="deferred")break;
 }
 return {enabled:true,processed,quarantined:Number(quarantined??0)};
}
