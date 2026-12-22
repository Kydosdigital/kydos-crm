import {supabaseAdmin} from "@/lib/supabase/admin";
import {verifyUnsubToken} from "@/lib/messaging";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Robots-Tag":"noindex, nofollow"};
/** Standard mailbox one-click POST and explicit footer-form confirmation. Never mutate on GET. */
export async function POST(req:Request,{params}:{params:Promise<{contact:string}>}){
 const {contact}=await params;
 const url=new URL(req.url),token=url.searchParams.get("t");
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(contact)||!token||!process.env.CRON_SECRET||!verifyUnsubToken(contact,token))return new Response("Invalid unsubscribe link",{status:404,headers});
 const length=Number(req.headers.get("content-length")??"0");if(!Number.isFinite(length)||length>4096)return new Response("Invalid request",{status:400,headers});
 const type=req.headers.get("content-type")??"";
 if(!type.startsWith("application/x-www-form-urlencoded")&&!type.startsWith("multipart/form-data"))return new Response("Invalid request",{status:400,headers});
 let form:FormData;
 try{
  const reader=req.body?.getReader();if(!reader)return new Response("Invalid request",{status:400,headers});
  const bytes=new Uint8Array(4096);let offset=0;
  for(;;){const {done,value}=await reader.read();if(done)break;if(offset+value.byteLength>bytes.length){await reader.cancel();return new Response("Invalid request",{status:400,headers});}bytes.set(value,offset);offset+=value.byteLength;}
  form=await new Response(bytes.slice(0,offset),{headers:{"Content-Type":type}}).formData();
 }catch{return new Response("Invalid request",{status:400,headers});}
 const mailbox=form.get("List-Unsubscribe")==="One-Click";
 const footer=form.get("confirm")==="yes"&&req.headers.get("origin")===url.origin;
 if(!mailbox&&!footer)return new Response("Confirmation required",{status:400,headers});
 const {data,error}=await supabaseAdmin().rpc("unsubscribe_marketing_contact",{p_contact:contact});
 if(error)return new Response("Unable to update preferences. Please try again.",{status:503,headers});
 if(data!==true)return new Response("Contact is unavailable",{status:404,headers});
 if(mailbox)return new Response(null,{status:204,headers});
 return new Response("<!doctype html><html lang=\"en-GB\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Unsubscribed</title><h1>You have been unsubscribed</h1><p>You will no longer receive marketing messages from us.</p></html>",{headers:{...headers,"Content-Type":"text/html; charset=utf-8","Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'"}});
}
