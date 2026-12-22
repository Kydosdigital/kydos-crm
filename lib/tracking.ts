import { createHmac, timingSafeEqual } from "crypto";

const appUrl = () => process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
const sig = (m: string, u: string) => createHmac("sha256", process.env.CRON_SECRET!).update(`${m}|${u}`).digest("hex").slice(0, 24);

const redirectSig=(m:string,u:string,d:string)=>createHmac("sha256",process.env.CRON_SECRET!).update(JSON.stringify(["click-v2",m,u,d])).digest("hex").slice(0,24);
const openSig = (m: string) => createHmac("sha256", process.env.CRON_SECRET!).update(`open|${m}`).digest("hex").slice(0, 24);

export function verifyOpen(m: string, s: string) {
  const a = Buffer.from(openSig(m)), b = Buffer.from(s);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function verifyClick(m: string, u: string, s: string, redirect?:string) {
  const a = Buffer.from(redirect===undefined?sig(m,u):redirectSig(m,u,redirect)), b = Buffer.from(s);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type EmailUtm={website:string|null|undefined;campaign:string;content?:string};
function decodeAttribute(raw:string){
 const entities:Record<string,string>={"&amp;":"&","&quot;":'"',"&lt;":"<","&gt;":">","&#39;":"'"};
 return raw.replace(/&(?:amp|quot|lt|gt|#39);/g,v=>entities[v]);
}
/** Only add default UTMs to an explicitly configured, same-origin website link.
 * Never alter external booking/payment destinations, private links or signed query strings. */
export function marketingUtmDestination(url:URL,utm?:EmailUtm){
 if(!utm?.website||!utm.campaign||url.username||url.password||url.protocol!=="https:")return null;
 let site:URL;try{site=new URL(utm.website);}catch{return null;}
 if(site.origin!==url.origin||url.origin===new URL(appUrl()).origin)return null;
 if(/\/(?:checkout|pay|payment|invoice|auth|login|reset|unsubscribe|verify)(?:[\/]|$)/i.test(url.pathname))return null;
 // Do not touch arbitrary pre-existing query parameters: they may sign or encode a destination.
 if([...url.searchParams.keys()].some(k=>!/^utm_(source|medium|campaign|content|term|id)$/i.test(k)))return null;
 const tagged=new URL(url.href);
 const defaults:Record<string,string>={utm_source:"kydos_crm",utm_medium:"email",utm_campaign:utm.campaign};
 if(utm.content)defaults.utm_content=utm.content;
 for(const [k,v] of Object.entries(defaults))if(![...tagged.searchParams.keys()].some(existing=>existing.toLowerCase()===k))tagged.searchParams.set(k,v);
 return tagged.href===url.href?null:tagged.href;
}
/** Sign the original click destination and optional independently signed UTM redirect.
 * Workflow matching continues to use the original URL, not added marketing parameters. */
export function trackHtml(html:string,messageId:string,utm?:EmailUtm){
 const app=appUrl().replace(/\/$/,"");
 const out=html.replace(/href="(https?:\/\/[^"]+)"/g,(full,raw:string)=>{
  const url=decodeAttribute(raw);
  if(url.includes("/u/")||url.startsWith(`${app}/a/`)||url.startsWith(`${app}/api/unsubscribe/`)||url.startsWith(`${app}/api/t/`))return full;
  let target:URL;try{target=new URL(url);}catch{return full;}
  if(target.username||target.password)return full;
  const tagged=marketingUtmDestination(target,utm);
  const signature=tagged?redirectSig(messageId,url,tagged):sig(messageId,url);
  return `href="${app}/api/t/c?m=${messageId}&u=${encodeURIComponent(url)}&s=${signature}${tagged?`&d=${encodeURIComponent(tagged)}`:""}"`;
 });
 return `${out}<img src="${app}/api/t/o?m=${messageId}&s=${openSig(messageId)}" width="1" height="1" alt="" style="display:none">`;
}

/** Turns bare URLs in plain text into anchors so they can be click tracked. */
export function linkify(text: string) {
  return text.replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2">$2</a>');
}

