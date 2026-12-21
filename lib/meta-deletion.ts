import "server-only";
import {supabaseAdmin} from "@/lib/supabase/admin";
import {verifyMetaSignedRequest} from "@/lib/meta-signed-request";
import {isUuid} from "@/lib/meta-connection";

// Must remain callable when new connections are disabled. It verifies Meta's
// signature, not a CRM session or the publishing feature flag.
export async function metaDeletion(req:Request){
 const secret=process.env.META_PUBLISHING_APP_SECRET,app=process.env.NEXT_PUBLIC_APP_URL;
 if(!secret||!app)return new Response("Unavailable",{status:503});
 let origin:string;
 try{const u=new URL(app);if(u.protocol!=="https:"||new URL(req.url).origin!==u.origin)throw new Error();origin=u.origin;}catch{return new Response("Unavailable",{status:503});}
 let claims:ReturnType<typeof verifyMetaSignedRequest>;
 try{
  const form=await req.formData();
  claims=verifyMetaSignedRequest(String(form.get("signed_request")??""),secret);
 }catch{return new Response("Invalid request",{status:400});}
 const {data,error}=await supabaseAdmin().rpc("meta_delete_provider_user",{p_provider_user:claims.userId,p_issued_at:claims.issuedAt,p_request_hash:claims.hash});
 if(error||typeof data!=="string"||!isUuid(data))return new Response("Unable to process request",{status:503});
 return Response.json({url:new URL("/f/social-data-deletion?code="+data,origin).toString(),confirmation_code:data},{headers:{"Cache-Control":"no-store"}});
}
