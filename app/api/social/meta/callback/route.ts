import {NextRequest,NextResponse} from "next/server";
import {metaSession} from "@/lib/meta-session";
import {META_STATE_COOKIE,equalState,stateHash,discoverMeta} from "@/lib/meta-connection";
export const maxDuration=60;
export const dynamic="force-dynamic";
export async function GET(req:NextRequest){
 const s=await metaSession();
 if(!s||req.nextUrl.origin!==s.config.origin)return new Response("Forbidden",{status:403});
 const back=(message:string,session?:string)=>{
  const u=new URL("/social-accounts",s.config.origin);
  u.searchParams.set(session?"session":"notice",session??message);
  const res=NextResponse.redirect(u,303);
  res.cookies.set(META_STATE_COOKIE,"",{httpOnly:true,secure:true,sameSite:"lax",path:"/api/social/meta",maxAge:0});
  return res;
 };
 const state=req.nextUrl.searchParams.get("state")??"",code=req.nextUrl.searchParams.get("code")??"";
 if(!state||state.length>128||!equalState(state,req.cookies.get(META_STATE_COOKIE)?.value??""))return back("invalid");
 const {data:row,error}=await s.admin.from("meta_connect_sessions").update({status:"exchanging"})
  .eq("workspace_id",s.workspace).eq("user_id",s.user).eq("state_hash",stateHash(state)).eq("status","pending").gt("expires_at",new Date().toISOString()).select("id").maybeSingle();
 if(error||!row)return back("expired");
 try{
  if(!code||code.length>8192||req.nextUrl.searchParams.has("error"))throw new Error("Consent declined");
  const result=await discoverMeta(s.config,code);
  if(!result.candidates.length)throw new Error("No eligible destinations");
  const {error:insertError}=await s.admin.from("meta_connect_candidates").insert(result.candidates.map(c=>({...c,workspace_id:s.workspace,session_id:row.id})));
  if(insertError)throw new Error("Could not save candidates");
  const {data:ready,error:readyError}=await s.admin.from("meta_connect_sessions").update({status:"ready",provider_user_id:result.providerUserId})
   .eq("workspace_id",s.workspace).eq("user_id",s.user).eq("id",row.id).eq("status","exchanging").gt("expires_at",new Date().toISOString()).select("id").maybeSingle();
  if(readyError||!ready)throw new Error("Connection expired");
  return back("",row.id);
 }catch{
  await s.admin.from("meta_connect_candidates").delete().eq("workspace_id",s.workspace).eq("session_id",row.id);
  await s.admin.from("meta_connect_sessions").update({status:"failed"}).eq("workspace_id",s.workspace).eq("id",row.id).eq("user_id",s.user);
  return back("failed");
 }
}
