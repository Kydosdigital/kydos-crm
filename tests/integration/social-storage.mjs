import assert from "node:assert/strict";
import {randomUUID,randomBytes} from "node:crypto";
import {createClient} from "@supabase/supabase-js";

const url=process.env.LOCAL_SUPABASE_URL??"";
if(!["127.0.0.1","localhost"].includes(new URL(url).hostname))throw new Error("Refusing non-local Supabase");
const anon=process.env.LOCAL_SUPABASE_ANON_KEY,service=process.env.LOCAL_SUPABASE_SERVICE_ROLE_KEY;
assert.ok(anon&&service,"local keys required");
const opts={auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}};
const admin=createClient(url,service,opts);
function ok(r,label){assert.ok(!r.error,label+": "+(r.error?.message??""));return r.data;}
const a=randomUUID(),b=randomUUID();
ok(await admin.from("workspaces").insert([{id:a},{id:b}]),"synthetic workspaces");
async function identity(ws,role){
 const email=randomUUID()+"@example.test",password=randomBytes(24).toString("base64url")+"!Aa1";
 const {user}=ok(await admin.auth.admin.createUser({email,password,email_confirm:true}),"create confirmed local user");
 ok(await admin.from("workspace_members").insert({workspace_id:ws,user_id:user.id,role}),"synthetic membership");
 const client=createClient(url,anon,opts);
 ok(await client.auth.signInWithPassword({email,password}),"real local Auth");
 return {client,id:user.id};
}
const staffA=await identity(a,"owner"),staffB=await identity(b,"owner"),viewer=await identity(a,"client");
const image=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/MkAAAAASUVORK5CYII=","base64");
async function reserve(client,ws,name,size){
 const id=randomUUID(),path=ws+"/"+id;
 ok(await client.from("media_assets").insert({id,workspace_id:ws,name,object_path:path,mime_type:"image/png",size_bytes:size}),"reserve "+name);
 return {id,path};
}
const good=await reserve(staffA.client,a,"actual.png",image.length);
ok(await staffA.client.storage.from("crm-media").upload(good.path,image,{contentType:"image/png",upsert:false}),"real upload");
const available=ok(await staffA.client.from("ready_media_assets").select("id").eq("id",good.id),"ready view");
assert.equal(available.length,1,"actual metadata size/MIME matches");
const signed=ok(await staffA.client.storage.from("crm-media").createSignedUrl(good.path,60),"staff signed URL");
const download=await fetch(signed.signedUrl);assert.equal(download.status,200);assert.deepEqual(Buffer.from(await download.arrayBuffer()),image);
assert.equal(ok(await staffB.client.from("ready_media_assets").select("id").eq("id",good.id),"tenant B read").length,0);
assert.ok((await staffB.client.storage.from("crm-media").createSignedUrl(good.path,60)).error,"other tenant cannot sign URL");
assert.equal(ok(await viewer.client.from("ready_media_assets").select("id").eq("id",good.id),"client view").length,1);
assert.ok((await viewer.client.storage.from("crm-media").upload(a+"/"+randomUUID(),image,{contentType:"image/png"})).error,"client cannot upload");
const invalid=await reserve(staffA.client,a,"wrong-size.png",image.length+1);
ok(await staffA.client.storage.from("crm-media").upload(invalid.path,image,{contentType:"image/png",upsert:false}),"mismatched size actual upload");
const missing=await reserve(staffA.client,a,"interrupted.png",image.length);
assert.equal(ok(await staffA.client.from("ready_media_assets").select("id").in("id",[invalid.id,missing.id]),"no incomplete ready assets").length,0);
const postArgs={p_workspace:a,p_client:"synthetic",p_platform:"facebook",p_caption:"synthetic post",p_media_url:null,p_scheduled_at:new Date().toISOString(),p_approval:false,p_assets:[missing.id]};
assert.ok((await staffA.client.rpc("create_post_with_media",postArgs)).error,"incomplete RPC attachment denied");
ok(await staffA.client.rpc("create_post_with_media",{...postArgs,p_assets:[good.id]}),"valid real RPC attachment");
// Age fixture rows with service role only. No production or customer data used.
ok(await admin.from("media_assets").update({created_at:new Date(Date.now()-48*3600_000).toISOString()}).in("id",[good.id,invalid.id,missing.id]),"age fixture");
const claims=ok(await admin.rpc("media_cleanup_claim",{p_workspace:a,p_limit:10}),"claim real cleanup");
assert.equal(claims.length,2);
for(const row of claims){
 const args={p_workspace:a,p_asset:row.asset_id,p_token:row.token};
 const decision=ok(await admin.rpc("media_cleanup_inspect",args),"inspect real Storage metadata");
 if(row.asset_id===invalid.id){
  assert.equal(decision,"remove");
  ok(await admin.storage.from("crm-media").remove([row.object_path]),"real Storage API removal");
 }else assert.equal(decision,"missing");
 assert.equal(ok(await admin.rpc("media_cleanup_finish",args),"verify cleanup"),true);
}
assert.ok((await admin.storage.from("crm-media").download(invalid.path)).error,"invalid object removed from actual Storage");
assert.equal(ok(await staffA.client.from("ready_media_assets").select("id").eq("id",good.id),"valid asset remains").length,1);
assert.ok((await staffA.client.storage.from("crm-media").upload(missing.path,image,{contentType:"image/png"})).error,"quarantined reservation cannot upload");
console.log("REAL_SUPABASE_AUTH_STORAGE_PASS");
