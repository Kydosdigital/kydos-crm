// Pure CSV parsing/planning; no provider or automation side effects.
export type ImportField={key:string;label:string;type:string;options?:string[]};
export type ImportDefaults={extraTag?:string|null;source?:string|null;consentSource?:string|null;consentDate?:string|null;emailConsent:boolean;whatsappConsent:boolean};
export function parseContactCsv(text:string):string[][]{
 const rows:string[][]=[];let row:string[]=[],cur="",quoted=false;
 text=text.replace(/^\uFEFF/,"");
 for(let i=0;i<text.length;i++){const ch=text[i];
  if(quoted){if(ch==='"'&&text[i+1]==='"'){cur+='"';i++;}else if(ch==='"')quoted=false;else cur+=ch;}
  else if(ch==='"')quoted=true;
  else if(ch===","){row.push(cur);cur="";}
  else if(ch==="\n"||ch==="\r"){if(ch==="\r"&&text[i+1]==="\n")i++;row.push(cur);cur="";if(row.some(x=>x.trim()))rows.push(row);row=[];}
  else cur+=ch;
 }
 if(quoted)throw new Error("Unclosed CSV quote.");
 row.push(cur);if(row.some(x=>x.trim()))rows.push(row);return rows;
}
function day(raw:string):string|null{
 if(!raw)return null;
 if(!/^\d{4}-\d{2}-\d{2}$/.test(raw))throw new Error("Use ISO dates (YYYY-MM-DD).");
 const d=new Date(raw+"T00:00:00Z");if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==raw||d.getTime()>Date.now())throw new Error("Invalid or future date.");
 return raw;
}
function affirmative(raw:string,otherwise:boolean){
 if(!raw)return otherwise;
 if(["yes","true","1","opted in"].includes(raw.toLowerCase()))return true;
 if(["no","false","0","opted out","unknown"].includes(raw.toLowerCase()))return false;
 throw new Error("Use yes/no for channel consent.");
}
function key(s:string){return s.trim().toLowerCase();}
export function compileContactImport(headers:string[],fields:ImportField[]){
 const h=headers.map(key);if(new Set(h).size!==h.length)throw new Error("Duplicate CSV header.");
 const index=(...names:string[])=>h.findIndex(v=>names.includes(v));
 const mappings: [number,ImportField][]=[];
 for(let i=0;i<h.length;i++){
  const prefix=h[i].startsWith("custom.");
  // Explicit namespaced custom fields avoid collision with standard columns.
  if(!prefix)continue;
  const f=fields.find(x=>key(x.key)===h[i].slice(7));
  if(!f)throw new Error("Unknown custom field column: "+headers[i]);
  mappings.push([i,f]);
 }
 if(index("email","email address")<0&&index("phone","phone number","mobile")<0)throw new Error("Include an email or phone column.");
 return function plan(row:string[],d:ImportDefaults){
  const get=(...names:string[])=>String(row[index(...names)]??"").trim();
  const full=get("name","contact name","full name"),parts=full.split(/\s+/);
  const first=get("first name","first_name","firstname")||parts[0]||null;
  const last=get("last name","last_name","lastname")||parts.slice(1).join(" ")||null;
  const email=get("email","email address").toLowerCase()||null;
  if(email&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))throw new Error("Invalid email.");
  const rawPhone=get("phone","phone number","mobile");
  const tags=Array.from(new Set([...get("tags","tag").split(/[,;]/).map(t=>t.trim()).filter(Boolean),...(d.extraTag?[d.extraTag]:[])]));
  if(tags.length>100||tags.some(t=>t.length>100))throw new Error("Too many or oversized tags.");
  const custom:Record<string,string>=Object.create(null);
  for(const [i,f] of mappings){const v=String(row[i]??"").trim();if(!v)continue;
    if(f.type==="number"&&!Number.isFinite(Number(v)))throw new Error("Invalid number for "+f.key);
    if(f.type==="select"&&!f.options?.includes(v))throw new Error("Unknown option for "+f.key);
    if(f.type==="date"&&(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v))throw new Error("Invalid date for "+f.key);
    if(v.length>2000)throw new Error("Custom field too long.");custom[f.key]=v;
  }
  const source=get("source","original source")||d.source||"import";
  const date=day(get("date added","date_added","created_at"));
  const consentSource=get("consent_source","consent source")||d.consentSource||"";
  const consentDate=day(get("consent_date","consent date")||d.consentDate||"");
  const emailRaw=get("email_consent","email consent"),waRaw=get("whatsapp_consent","whatsapp consent");
  const emailConsent=affirmative(emailRaw,d.emailConsent);
  const whatsappConsent=affirmative(waRaw,d.whatsappConsent);
  if((emailConsent||whatsappConsent)&&(!consentSource||!consentDate))throw new Error("Affirmative channel consent requires evidence source and date.");
  const state=(yes:boolean,raw:string)=>yes?"confirmed":["no","false","0","opted out"].includes(raw.toLowerCase())?"declined":"unconfirmed";
  const consent={email:{status:state(emailConsent,emailRaw),source:consentSource||null,date:consentDate},whatsapp:{status:state(whatsappConsent,waRaw),source:consentSource||null,date:consentDate}};
  return {first_name:first,last_name:last,email,rawPhone,company:get("company name","company","business name")||null,tags,custom,source,created_at:date?date+"T00:00:00Z":undefined,marketing_consent:consent,email_opt_out:!emailConsent,sms_opt_out:true,whatsapp_opt_out:!whatsappConsent,consent_note:consentSource||null};
 };
}
