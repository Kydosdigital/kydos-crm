import {createHash,createHmac,timingSafeEqual} from "node:crypto";
import {supabaseAdmin} from "./supabase/admin";
import {parseContactCsv,compileContactImport,type ImportDefaults} from "./contactImport";
import {toE164} from "./messaging";
const str=(fd:FormData,k:string)=>String(fd.get(k)??"").trim()||null;
type Issue={row:number;reason:string};
export type ImportReview={created:number;merged:number;skipped:number;issues:Issue[];token?:string;error?:string;emailConsent:number;whatsappConsent:number};
export async function prepareReviewedImport(workspace:string,fd:FormData){
 const file=fd.get("file");
 if(!(file instanceof File)||file.size===0||file.size>5_000_000)throw Error("Choose a CSV file up to 5 MB.");
 const rows=parseContactCsv(await file.text());
 if(rows.length<2||rows.length>5001)throw Error("Use 1 to 5,000 data rows per import.");
 const {data:fields,error}=await supabaseAdmin().from("custom_fields").select("key,label,type,options").eq("workspace_id",workspace);
 if(error)throw Error("Could not load custom field definitions.");
 const plan=compileContactImport(rows.shift()!,fields??[]);
 const defaults:ImportDefaults={extraTag:str(fd,"extra_tag"),source:str(fd,"source"),consentSource:str(fd,"consent_note"),consentDate:str(fd,"consent_date"),emailConsent:fd.get("email_consent")==="on",whatsappConsent:fd.get("whatsapp_consent")==="on"};
 const prepared=[],issues:Issue[]=[];
 let emailConsent=0,whatsappConsent=0;
 for(let i=0;i<rows.length;i++){
  try{
   const {rawPhone,...p}=plan(rows[i],defaults);
   const phone=toE164(rawPhone);
   if(rawPhone&&(!phone||!/^\+[1-9]\d{7,14}$/.test(phone)))throw Error("Invalid phone");
   prepared.push({row:i+2,contact:{...p,phone}});
   if(!p.email_opt_out)emailConsent++;if(!p.whatsapp_opt_out)whatsappConsent++;
  }catch(e){issues.push({row:i+2,reason:e instanceof Error?e.message:"Invalid row"});}
 }
 return {prepared,issues,emailConsent,whatsappConsent};
}
function digest(rows:unknown){return createHash("sha256").update(JSON.stringify(rows)).digest("hex");}
function sign(workspace:string,rows:unknown,expires:number){
 const secret=process.env.CRON_SECRET;
 if(!secret)throw Error("Import review signing is unavailable.");
 return createHmac("sha256",secret).update(`contact-import-v1|${workspace}|${expires}|${digest(rows)}`).digest("hex");
}
export function importReviewToken(workspace:string,rows:unknown){const expires=Date.now()+15*60*1000;return `${expires}.${sign(workspace,rows,expires)}`;}
export function validImportReviewToken(workspace:string,rows:unknown,token:string){
 const [time,sig,...extra]=token.split("."),expiry=Number(time);
 if(extra.length||!Number.isSafeInteger(expiry)||expiry<Date.now()||expiry>Date.now()+15*60*1000||!/^[a-f0-9]{64}$/.test(sig??""))return false;
 const actual=Buffer.from(sig,"hex"),expected=Buffer.from(sign(workspace,rows,expiry),"hex");return timingSafeEqual(actual,expected);
}
