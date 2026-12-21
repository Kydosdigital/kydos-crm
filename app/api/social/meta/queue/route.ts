import {NextResponse} from "next/server";
import {metaAdminSession} from "@/lib/meta-session";
import {isUuid,sameOrigin} from "@/lib/meta-connection";
import {publishingConfig,processMetaPublishing} from "@/lib/meta-publish";
export const maxDuration=60;
export async function POST(req:Request){
 const s=await metaAdminSession();
 if(!s||!sameOrigin(req,s))return new Response("Forbidden",{status:403});
 const f=await req.formData(),post=String(f.get("post")??""),mode=String(f.get("mode")??"");
 const accounts=f.getAll("account").map(String);
 if(!isUuid(post)||!["now","scheduled","cancel"].includes(mode))return new Response("Invalid request",{status:400});
 const back=(notice:string)=>NextResponse.redirect(new URL("/calendar?publishing="+notice,s.origin),303);
 if(mode==="cancel"){
  const {data,error}=await s.admin.rpc("cancel_meta_post",{p_workspace:s.workspace,p_user:s.user,p_post:post});
  return back(error||!data?"cancel_failed":"cancelled");
 }
 if(!publishingConfig())return new Response("Publishing disabled",{status:403});
 if(accounts.length<1||accounts.length>10||new Set(accounts).size!==accounts.length||accounts.some(id=>!isUuid(id)))return new Response("Invalid selection",{status:400});
 const {error}=await s.admin.rpc("queue_meta_post",{p_workspace:s.workspace,p_user:s.user,p_post:post,p_accounts:accounts,p_immediate:mode==="now"});
 if(error)return back("queue_failed");
 if(mode==="now"){
  try{await processMetaPublishing(post);}catch{/* Queued/claimed state is authoritative. No retry here. */}
 }
 return back("queued");
}
