import {supabaseAdmin} from "@/lib/supabase/admin";
import {verifyAction} from "@/lib/marketingActionLinks";
export const dynamic="force-dynamic";
const headers={"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Referrer-Policy":"no-referrer","Content-Security-Policy":"default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'","X-Robots-Tag":"noindex, nofollow"};
const esc=(s:string)=>s.replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]!));
const html=(content:string,status=200)=>new Response(`<!doctype html><html lang="en-GB"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Confirm your choice</title><main><h1>Confirm your choice</h1>${content}</main></html>`,{status,headers});
type Params={params:Promise<{message:string;link:string;token:string}>};
export async function GET(_req:Request,{params}:Params){
 const {message,link,token}=await params;
 if(!verifyAction(message,link,token))return html("<p>This link is unavailable.</p>",404);
 const db=supabaseAdmin();
 const {data:m}=await db.from("messages").select("workspace_id").eq("id",message).eq("channel","email").eq("direction","out").in("status",["sent","delivered"]).maybeSingle();
 if(!m)return html("<p>This link is unavailable.</p>",404);
 const {data:l}=await db.from("marketing_action_links").select("label,active,expires_at,stop_marketing").eq("id",link).eq("workspace_id",m.workspace_id).maybeSingle();
 if(!l||!l.active||(l.expires_at&&Date.parse(l.expires_at)<=Date.now()))return html("<p>This link is unavailable or expired.</p>",404);
 return html(`<p>${esc(l.label)}</p>${l.stop_marketing?"<p>Confirming stops further marketing messages by email, SMS and WhatsApp.</p>":""}<form method="post"><button name="confirm" value="yes" type="submit">Confirm</button></form>`);
}
export async function POST(req:Request,{params}:Params){
 const {message,link,token}=await params;
 if(!verifyAction(message,link,token))return html("<p>This link is unavailable.</p>",404);
 const origin=req.headers.get("origin");if(origin!==new URL(req.url).origin)return html("<p>Open the confirmation page again.</p>",403);
 if(!req.headers.get("content-type")?.startsWith("application/x-www-form-urlencoded"))return html("<p>Invalid confirmation.</p>",400);
 const body=await req.text();if(body.length>128||new URLSearchParams(body).get("confirm")!=="yes")return html("<p>Confirmation required.</p>",400);
 const {data,error}=await supabaseAdmin().rpc("confirm_marketing_action",{p_message:message,p_link:link});
 if(error)return html("<p>Could not confirm. Please try again.</p>",503);
 return data==="confirmed"?html("<p>Thank you. Your choice is confirmed.</p>"):html("<p>This link is unavailable or expired.</p>",404);
}
