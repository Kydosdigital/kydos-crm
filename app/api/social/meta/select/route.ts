import {NextResponse} from "next/server";
import {metaSession} from "@/lib/meta-session";
import {isUuid,sameOrigin} from "@/lib/meta-connection";
export async function POST(req:Request){
 const s=await metaSession();
 if(!s||!sameOrigin(req,s.config))return new Response("Forbidden",{status:403});
 const f=await req.formData(),session=String(f.get("session")??"");
 const ids=f.getAll("candidate").map(String);
 if(!isUuid(session)||ids.length<1||ids.length>20||new Set(ids).size!==ids.length||ids.some(id=>!isUuid(id)))return new Response("Invalid selection",{status:400});
 const {error}=await s.admin.rpc("meta_connect_complete",{p_workspace:s.workspace,p_user:s.user,p_session:session,p_candidates:ids});
 return NextResponse.redirect(new URL("/social-accounts?notice="+(error?"selection_failed":"connected"),s.config.origin),303);
}
