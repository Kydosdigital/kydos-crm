import {reserveMarketingDispatch,marketingMessageFields,type MarketingMode,type CampaignAttribution} from "./marketingProtection";
import { supabaseAdmin } from "./supabase/admin";
import { templateComponents, validTemplateIdentity, withinWhatsAppWindow } from "./whatsappPolicy";

import { approvedWaTemplate } from "./whatsappTemplates";

type C = { id: string; first_name: string | null; phone: string | null; sms_opt_out: boolean; whatsapp_opt_out?:boolean|null };
type Ws = { id: string };
type Attribution = {runId:string;stepPosition:number};
const GRAPH = "https://graph.facebook.com/v23.0";

async function send(ws: Ws, c: C, base: Record<string,unknown>, payload: Record<string,unknown> | (()=>Promise<Record<string,unknown>>), freeText: boolean, attribution?: Attribution, marketingMode?:MarketingMode,campaign?:CampaignAttribution) {
  const db = supabaseAdmin();
  let record: string | undefined;
  try {
    const token = process.env.WHATSAPP_TOKEN, phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
    if (!token || !phoneId) throw new Error("WhatsApp is not configured");
    const {data: configured,error: workspaceError} = await db.from("workspaces").select("id").eq("slug",process.env.MCP_WORKSPACE_SLUG ?? "kydos-digital").eq("id",ws.id).maybeSingle();
    if (workspaceError || !configured) throw new Error("WhatsApp number is not assigned to this workspace");
    const {data: current,error: contactError} = await db.from("contacts").select("phone,sms_opt_out,whatsapp_opt_out").eq("workspace_id",ws.id).eq("id",c.id).maybeSingle();
    if(contactError||!current||!current.phone||current.phone!==c.phone||(current.whatsapp_opt_out??current.sms_opt_out)) throw new Error("Contact unavailable or opted out");
    if(freeText){
      const {data:last,error}=await db.from("messages").select("provider_received_at").eq("workspace_id",ws.id).eq("contact_id",c.id).eq("channel","whatsapp").eq("direction","in").not("provider_received_at","is",null).order("provider_received_at",{ascending:false}).limit(1).maybeSingle();
      if(error||!withinWhatsAppWindow(last?.provider_received_at)) throw new Error("24-hour reply window closed; use an approved template");
    }
    const requestPayload=typeof payload==="function"?await payload():payload;
    const {data:row,error:recordError}=await db.from("messages").insert({workspace_id:ws.id,contact_id:c.id,channel:"whatsapp",direction:"out",...base,status:"queued",...marketingMessageFields(marketingMode,campaign),...(attribution?{automation_run_id:attribution.runId,automation_step_position:attribution.stepPosition}:{})}).select("id").single();
    if(recordError||!row) throw new Error("Message audit record unavailable");
    record=row.id;
    if(marketingMode){const permit=await reserveMarketingDispatch(ws.id,c.id,row.id,"whatsapp",current.phone,marketingMode);
      if(permit!=="allowed"){await db.from("messages").update({status:"failed",error:`Marketing dispatch ${permit}; provider not called`}).eq("workspace_id",ws.id).eq("id",record);return {ok:false as const,error:permit};}
    }
    const r = await fetch(`${GRAPH}/${phoneId}/messages`, {
      method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},
      body:JSON.stringify({messaging_product:"whatsapp",to:current.phone.replace(/^\+/,""),...requestPayload}),
    });
    const j=await r.json();
    if(!r.ok) throw new Error(j?.error?.message??`WhatsApp ${r.status}`);
    const id=j.messages?.[0]?.id;
    if(typeof id!=="string"||!id) throw new Error("Provider acknowledgement uncertain; do not automatically retry");
    const {error:receiptError}=await db.from("messages").update({status:"sent",provider_id:id}).eq("workspace_id",ws.id).eq("id",record);
    if(receiptError) throw new Error("Provider accepted but receipt could not be saved; do not automatically retry");
    return {ok:true as const,providerId:id};
  } catch(e){
    if(record) await db.from("messages").update({status:"failed",error:String(e)}).eq("workspace_id",ws.id).eq("id",record);
    return {ok:false as const,error:String(e)};
  }
}

export async function sendWhatsAppTemplate(ws: Ws,c: C,template:string,vars:string[],lang="en_GB",attribution?:Attribution,marketingMode?:MarketingMode,campaign?:CampaignAttribution){
  if(!validTemplateIdentity(template,lang)) return {ok:false as const,error:"Invalid WhatsApp template name or language"};
  return send(ws,c,{subject:template,body:`[template ${template}] ${vars.join(" | ")}`},async()=>({type:"template",template:{name:template,language:{code:lang},components:templateComponents(await approvedWaTemplate(template,lang),vars)}}),false,attribution,marketingMode,campaign);
}
export async function sendWhatsAppText(ws:Ws,c:C,text:string,marketingMode?:MarketingMode){
  return send(ws,c,{body:text},{type:"text",text:{body:text}},true,undefined,marketingMode);
}
