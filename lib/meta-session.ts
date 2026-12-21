import "server-only";
import {supabaseServer} from "@/lib/supabase/server";
import {supabaseAdmin} from "@/lib/supabase/admin";
import {getWorkspaces,currentRole} from "@/lib/workspace";
import {metaConfig,isUuid} from "@/lib/meta-connection";

// Admin safety controls (cancel/disconnect) stay available when new connections
// and publishing execution are switched off. They do not need provider secrets.
export async function metaAdminSession(){
 const workspace=process.env.META_PUBLISHING_WORKSPACE_ID,app=process.env.NEXT_PUBLIC_APP_URL;
 if(!workspace||!isUuid(workspace)||!app)return null;
 let origin:string;
 try{const u=new URL(app);if(u.protocol!=="https:"||u.pathname!=="/"||u.username||u.password||u.search||u.hash)return null;origin=u.origin;}catch{return null;}
 const db=await supabaseServer();
 const {data,error}=await db.auth.getUser();
 if(error||!data.user)return null;
 const {data:aal,error:aalError}=await db.auth.mfa.getAuthenticatorAssuranceLevel();
 if(aalError||!aal||(aal.nextLevel==="aal2"&&aal.currentLevel!=="aal2"))return null;
 const {active}=await getWorkspaces();
 if(!active||active.id!==workspace)return null;
 const role=await currentRole(active.id);
 if(role!=="owner"&&role!=="admin")return null;
 return {origin,user:data.user.id,workspace:active.id,admin:supabaseAdmin()};
}
export async function metaSession(){
 const config=metaConfig();
 if(!config)return null;
 const s=await metaAdminSession();
 if(!s||s.workspace!==config.workspace||s.origin!==config.origin)return null;
 return {...s,config};
}
