import "server-only";
import {supabaseServer} from "@/lib/supabase/server";
import {supabaseAdmin} from "@/lib/supabase/admin";
import {getWorkspaces,currentRole} from "@/lib/workspace";
import {metaConfig} from "@/lib/meta-connection";

// Fails closed on role, active workspace, Auth or config mismatch.
export async function metaSession(){
 const config=metaConfig();
 if(!config)return null;
 const db=await supabaseServer();
 const {data,error}=await db.auth.getUser();
 if(error||!data.user)return null;
 const {data:aal,error:aalError}=await db.auth.mfa.getAuthenticatorAssuranceLevel();
 if(aalError||!aal||(aal.nextLevel==="aal2"&&aal.currentLevel!=="aal2"))return null;
 const {active}=await getWorkspaces();
 if(!active||active.id!==config.workspace)return null;
 const role=await currentRole(active.id);
 if(role!=="owner"&&role!=="admin")return null;
 return {config,user:data.user.id,workspace:active.id,admin:supabaseAdmin()};
}
