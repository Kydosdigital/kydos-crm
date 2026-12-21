import {supabaseAdmin} from "@/lib/supabase/admin";
import {isUuid} from "@/lib/meta-connection";
export const dynamic="force-dynamic";
export async function GET(req:Request){
 const secret=process.env.CRON_SECRET;
 if(!secret||req.headers.get("authorization")!==`Bearer ${secret}`)return new Response("Unauthorized",{status:401});
 const workspace=process.env.META_PUBLISHING_WORKSPACE_ID;
 if(!workspace||!isUuid(workspace))return Response.json({mode:"disabled"});
 const {data,error}=await supabaseAdmin().rpc("meta_prune_sessions",{p_workspace:workspace});
 if(error)return Response.json({error:"Maintenance unavailable"},{status:503});
 return Response.json({expiredSessionsRemoved:data});
}
