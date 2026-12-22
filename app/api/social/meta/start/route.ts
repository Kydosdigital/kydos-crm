import {NextResponse} from "next/server";
import {metaSession} from "@/lib/meta-session";
import {META_STATE_COOKIE,newState,stateHash,loginUrl,sameOrigin} from "@/lib/meta-connection";
export const dynamic="force-dynamic";
export async function POST(req:Request){
 const s=await metaSession();
 if(!s||!sameOrigin(req,s.config))return new Response("Forbidden",{status:403});
 const state=newState();
 const {error}=await s.admin.from("meta_connect_sessions").insert({workspace_id:s.workspace,user_id:s.user,state_hash:stateHash(state)});
 if(error)return new Response("Unable to start connection",{status:503});
 const response=NextResponse.redirect(loginUrl(s.config,state),303);
 response.cookies.set(META_STATE_COOKIE,state,{httpOnly:true,secure:true,sameSite:"lax",path:"/api/social/meta",maxAge:600});
 return response;
}
