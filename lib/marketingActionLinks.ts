import {createHmac,timingSafeEqual} from "node:crypto";
export const actionSlug=/^[a-z0-9_][a-z0-9_-]{0,63}$/;
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const marker=/\[action:\s*([a-z0-9_-]+)\s*\]/g;
export function actionSlugs(body:string){return [...new Set([...body.matchAll(marker)].map(m=>m[1]))];}
export function actionSignature(message:string,link:string,secret=process.env.CRON_SECRET){
 if(!secret)throw new Error("Action signing key unavailable");
 return createHmac("sha256",secret).update(`marketing-action-v1|${message}|${link}`).digest("hex");
}
export function verifyAction(message:string,link:string,token:string,secret=process.env.CRON_SECRET){
 if(!secret||!uuid.test(message)||!uuid.test(link)||!/^([0-9a-f]{64})$/.test(token))return false;
 return timingSafeEqual(Buffer.from(token),Buffer.from(actionSignature(message,link,secret)));
}
export function expandActionLinks(body:string,message:string,definitions:{id:string;slug:string;label:string}[],base:string){
 const bySlug=new Map(definitions.map(x=>[x.slug,x]));
 return body.replace(marker,(_,slug:string)=>{
  const item=bySlug.get(slug);
  if(!item||!uuid.test(item.id)||!actionSlug.test(slug)||!item.label.trim()||/[\[\]|\r\n]/.test(item.label))throw new Error(`Action link unavailable: ${slug}`);
  return `[button: ${item.label} | ${base.replace(/\/$/,"")}/a/${message}/${item.id}/${actionSignature(message,item.id)}]`;
 });
}
