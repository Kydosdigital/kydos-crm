import {NextResponse} from "next/server";
import {metaAdminSession} from "@/lib/meta-session";
import {isUuid,sameOrigin} from "@/lib/meta-connection";
export async function POST(req:Request){
 const s=await metaAdminSession();
 if(!s||!sameOrigin(req,s))return new Response("Forbidden",{status:403});
 const id=String((await req.formData()).get("account")??"");
 if(!isUuid(id))return new Response("Invalid account",{status:400});
 const {data,error}=await s.admin.rpc("meta_disconnect_account",{p_workspace:s.workspace,p_user:s.user,p_account:id});
 return NextResponse.redirect(new URL("/social-accounts?notice="+(error||data!==true?"disconnect_failed":"disconnected"),s.origin),303);
}
