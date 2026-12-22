/** Only Meta's signed inbound timestamp, not arrival time, starts a service window. */
export function metaInboundTime(value: unknown, now = Date.now()): string | null {
  if (typeof value !== "string" || !/^\d{1,12}$/.test(value)) return null;
  const ms = Number(value) * 1000;
  return Number.isSafeInteger(ms) && ms > 0 && ms <= now ? new Date(ms).toISOString() : null;
}
export function withinWhatsAppWindow(timestamp: string | null | undefined, now = Date.now()): boolean {
  const ms = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(ms) && ms <= now && now - ms < 24 * 60 * 60 * 1000;
}
export function validTemplateIdentity(name: string, lang: string): boolean {
  return /^[a-z0-9_]+$/.test(name) && /^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(lang);
}

export function templateComponents(template: {components?:{type:string;format?:string;text?:string;buttons?:{type:string;text?:string;url?:string}[]}[]}, vars:string[]) {
 const components:Record<string,unknown>[]=[];
 const parts=template.components??[];
 const body=parts.find(c=>c.type==="BODY")?.text;
 if(typeof body!=="string") throw new Error("Approved template body unavailable");
 const slots=[...new Set(body.match(/\{\{\d+\}\}/g)??[])];
 if(slots.length!==vars.length||vars.some(v=>!v.trim())||slots.some((_,i)=>!slots.includes(`{{${i+1}}}`))||/\{\{[^0-9}]/.test(body)) throw new Error("Template variables do not match approved body");
 const header=parts.find(c=>c.type==="HEADER");
 if(header&&(header.format!=="TEXT"||header.text?.includes("{{"))) throw new Error("Dynamic or media headers are not supported");
 if(vars.length) components.push({type:"body",parameters:vars.map(text=>({type:"text",text}))});
 for(const [index,b] of (parts.find(c=>c.type==="BUTTONS")?.buttons??[]).entries()) {
   if(b.type==="QUICK_REPLY"&&b.text) components.push({type:"button",sub_type:"quick_reply",index:String(index),parameters:[{type:"payload",payload:b.text}]});
   else if(b.type==="URL"&&b.url&&!b.url.includes("{{")) continue;
   else if(b.type==="PHONE_NUMBER") continue;
   else throw new Error("Unsupported approved template button");
 }
 return components;
}
