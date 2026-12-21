import "server-only";
import {createCipheriv,createDecipheriv,createHash,randomBytes,timingSafeEqual} from "node:crypto";

export const META_STATE_COOKIE="kydos_meta_state";
export const isUuid=(v:string)=>/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const stateHash=(v:string)=>createHash("sha256").update(v).digest("hex");
export const newState=()=>randomBytes(32).toString("base64url");
export function equalState(a:string,b:string){
 const x=Buffer.from(a),y=Buffer.from(b);
 return x.length===y.length&&timingSafeEqual(x,y);
}
export function metaConfig(){
 if(process.env.META_PUBLISHING_ENABLED!=="true") return null;
 const {META_PUBLISHING_APP_ID:appId,META_PUBLISHING_APP_SECRET:secret,META_PUBLISHING_CONFIG_ID:configId,META_PUBLISHING_TOKEN_KEY:rawKey,META_PUBLISHING_WORKSPACE_ID:workspace,NEXT_PUBLIC_APP_URL:appUrl}=process.env;
 if(!appId||!secret||!configId||!rawKey||!workspace||!appUrl||!isUuid(workspace)||!/^\d+$/.test(appId)||!/^\d+$/.test(configId)) return null;
 const key=Buffer.from(rawKey,"base64");
 if(key.length!==32) return null;
 const version=process.env.META_PUBLISHING_GRAPH_VERSION??"v27.0";
 if(!/^v\d{2}\.0$/.test(version)) return null;
 try{
  const u=new URL(appUrl);
  if(u.protocol!=="https:"||u.username||u.password||u.pathname!=="/"||u.search||u.hash) return null;
  return {appId,secret,configId,key,workspace,origin:u.origin,version,callback:u.origin+"/api/social/meta/callback"};
 }catch{return null;}
}
export type MetaConfig=NonNullable<ReturnType<typeof metaConfig>>;
export const sameOrigin=(req:Request,c:{origin:string})=>req.headers.get("origin")===c.origin&&new URL(req.url).origin===c.origin;
export function loginUrl(c:MetaConfig,state:string){
 const u=new URL("https://www.facebook.com/"+c.version+"/dialog/oauth");
 u.search=new URLSearchParams({client_id:c.appId,config_id:c.configId,redirect_uri:c.callback,state,response_type:"code",override_default_response_type:"true"}).toString();
 return u;
}
// AES-GCM associated data binds each encrypted token to its workspace and destination.
function aad(ws:string,platform:string,id:string){return Buffer.from(JSON.stringify([ws,platform,id]));}
export function sealToken(key:Buffer,ws:string,platform:string,id:string,token:string){
 const iv=randomBytes(12),cipher=createCipheriv("aes-256-gcm",key,iv);
 cipher.setAAD(aad(ws,platform,id));
 const ciphertext=Buffer.concat([cipher.update(token,"utf8"),cipher.final()]);
 return ["v1",iv.toString("base64url"),cipher.getAuthTag().toString("base64url"),ciphertext.toString("base64url")].join(".");
}
export function openToken(key:Buffer,ws:string,platform:string,id:string,sealed:string){
 const [v,iv,tag,body,...rest]=sealed.split(".");
 if(v!=="v1"||!iv||!tag||!body||rest.length) throw new Error("Invalid encrypted token");
 const decipher=createDecipheriv("aes-256-gcm",key,Buffer.from(iv,"base64url"));
 decipher.setAAD(aad(ws,platform,id));
 decipher.setAuthTag(Buffer.from(tag,"base64url"));
 return Buffer.concat([decipher.update(Buffer.from(body,"base64url")),decipher.final()]).toString("utf8");
}
type Candidate={platform:"facebook"|"instagram";external_id:string;provider_page_id:string;display_name:string;encrypted_token:string};
type Page={id?:string;name?:string;access_token?:string;tasks?:string[];instagram_business_account?:{id?:string;username?:string;name?:string}};
async function graph<T>(c:MetaConfig,path:string,params:Record<string,string>,token?:string):Promise<T>{
 const u=new URL("https://graph.facebook.com/"+c.version+"/"+path);
 u.search=new URLSearchParams(params).toString();
 // Provider/token/code details are never exposed to logs or UI.
 const r=await fetch(u,{headers:token?{Authorization:"Bearer "+token}:{},cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
 if(!r.ok) throw new Error("Meta request failed");
 const result=await r.json();
 if(result?.error) throw new Error("Meta request rejected");
 return result as T;
}
export async function discoverMeta(c:MetaConfig,code:string):Promise<{providerUserId:string;candidates:Candidate[]}>{
 const short=await graph<{access_token?:string}>(c,"oauth/access_token",{client_id:c.appId,client_secret:c.secret,redirect_uri:c.callback,code});
 if(!short.access_token) throw new Error("No Meta token");
 const long=await graph<{access_token?:string}>(c,"oauth/access_token",{grant_type:"fb_exchange_token",client_id:c.appId,client_secret:c.secret,fb_exchange_token:short.access_token});
 if(!long.access_token) throw new Error("No long lived token");
 const token=long.access_token;
 const me=await graph<{id?:string}>(c,"me",{fields:"id"},token);
 if(!me.id||!/^\d+$/.test(me.id)) throw new Error("Invalid Meta identity");
 const perms=await graph<{data?:{permission:string;status:string}[]}>(c,"me/permissions",{limit:"100"},token);
 const granted=new Set((perms.data??[]).filter(p=>p.status==="granted").map(p=>p.permission));
 if(!["pages_show_list","pages_read_engagement","pages_manage_posts"].every(p=>granted.has(p))) throw new Error("Publishing permissions missing");
 const ig=granted.has("instagram_basic")&&granted.has("instagram_content_publish");
 const candidates=new Map<string,Candidate>();
 let after="";
 for(let n=0;n<5;n++){
  const res=await graph<{data?:Page[];paging?:{next?:string;cursors?:{after?:string}}}>(c,"me/accounts",{fields:"id,name,access_token,tasks,instagram_business_account{id,username,name}",limit:"100",...(after?{after}:{})},token);
  for(const p of res.data??[]){
   if(!p.id||!/^\d+$/.test(p.id)||!p.name||!p.access_token||!p.tasks?.some(t=>t==="CREATE_CONTENT"||t==="MANAGE")) continue;
   const add=(platform:Candidate["platform"],id:string,name:string)=>{
    if(!/^\d+$/.test(id)||!name.trim())return;
    candidates.set(platform+":"+id,{platform,external_id:id,provider_page_id:p.id!,display_name:name.slice(0,255),encrypted_token:sealToken(c.key,c.workspace,platform,id,p.access_token!)});
   };
   add("facebook",p.id,p.name);
   const account=p.instagram_business_account;
   if(ig&&account?.id&&(account.username||account.name)) add("instagram",account.id,account.username?"@"+account.username:account.name!);
  }
  if(!res.paging?.next) return {providerUserId:me.id,candidates:[...candidates.values()]};
  after=res.paging.cursors?.after??"";
  if(!after) throw new Error("Meta account list incomplete");
 }
 throw new Error("Meta account list exceeds safe paging limit");
}
