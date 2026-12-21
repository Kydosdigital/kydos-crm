import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {randomBytes} from "node:crypto";
import {test} from "node:test";
import assert from "node:assert/strict";
const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
const modUrl=src=>"data:text/javascript;base64,"+Buffer.from(stripTypeScriptTypes(src,{mode:"strip"})).toString("base64");
const connUrl=modUrl(read("lib/meta-connection.ts").replace('import "server-only";',""));
const {sealToken}=await import(connUrl);
const worker=await import(modUrl(read("lib/meta-publish.ts").replace('import "server-only";',"").replace('from "@/lib/meta-connection"',`from "${connUrl}"`).replace('import {supabaseAdmin} from "@/lib/supabase/admin";','const supabaseAdmin=()=>{throw new Error("unexpected live client");};')));
function fixture(platform="facebook",image=false,extra={}){
 const key=randomBytes(32),workspace="test-workspace",destination=platform==="facebook"?"123":"345";
 const config={key,workspace,version:"v27.0"};
 const row={platform,external_id:destination,encrypted_token:sealToken(key,workspace,platform,destination,"synthetic-token"),caption:"Test post",object_path:image?workspace+"/asset":null,container_id:null,attempts:1,...extra};
 const calls=[];
 const db={rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==="claim_meta_publish")return {data:[{job_id:"job",token:"claim"}]};
  if(name==="inspect_meta_publish")return {data:[row]};
  return {data:true};
 },storage:{from:()=>({createSignedUrl:async()=>({data:{signedUrl:"https://example.test/image.jpg"}})})}};
 return {config,row,calls,db};
}
test("Facebook text publishes once and records a real post ID",async t=>{
 const x=fixture();let count=0;
 t.mock.method(globalThis,"fetch",async(url,options)=>{count++;assert.equal(new URL(url).pathname,"/v27.0/123/feed");assert.equal(options.headers.Authorization,"Bearer synthetic-token");return Response.json({id:"123_456"});});
 const result=await worker.executeMetaJob(x.config,x.db);
 assert.equal(count,1);assert.equal(result.status,"succeeded");
 assert.equal(x.calls.at(-1).args.p_provider_id,"123_456");
});
test("ambiguous public write becomes unknown and is never retried",async t=>{
 const x=fixture();let count=0;
 t.mock.method(globalThis,"fetch",async()=>{count++;throw new Error("network timeout");});
 const result=await worker.executeMetaJob(x.config,x.db);
 assert.equal(count,1);assert.equal(result.status,"unknown");
 assert.equal(x.calls.at(-1).args.p_status,"unknown");
});
test("Facebook photo ID without public post ID stays unknown",async t=>{
 const x=fixture("facebook",true);
 t.mock.method(globalThis,"fetch",async()=>Response.json({id:"999"}));
 assert.equal((await worker.executeMetaJob(x.config,x.db)).status,"unknown");
});
test("Instagram persists container before publish and confirms post ID",async t=>{
 const x=fixture("instagram",true);let called=0;
 t.mock.method(globalThis,"fetch",async(url)=>{
  called++;const p=new URL(url).pathname;
  if(p.endsWith("/media"))return Response.json({id:"654"});
  if(p.endsWith("/654")){assert.ok(x.calls.some(c=>c.name==="store_meta_container"));return Response.json({status_code:"FINISHED"});}
  assert.ok(p.endsWith("/media_publish"));return Response.json({id:"987"});
 });
 assert.equal((await worker.executeMetaJob(x.config,x.db)).status,"succeeded");
 assert.equal(called,3);assert.equal(x.calls.at(-1).args.p_provider_id,"987");
});
test("Instagram incomplete container defers without public publish",async t=>{
 const x=fixture("instagram",true,{container_id:"654",attempts:2});let called=0;
 t.mock.method(globalThis,"fetch",async(url)=>{called++;assert.ok(new URL(url).pathname.endsWith("/654"));return Response.json({status_code:"IN_PROGRESS"});});
 assert.equal((await worker.executeMetaJob(x.config,x.db)).status,"waiting");assert.equal(called,1);
});
test("Revocation between inspection and public write blocks call",async t=>{
 const x=fixture();let reads=0;
 const old=x.db.rpc;
 x.db.rpc=async(name,args)=>name==="inspect_meta_publish"&&++reads>1?{data:[]}:old(name,args);
 const fetchMock=t.mock.method(globalThis,"fetch",async()=>{throw new Error("must not send");});
 assert.equal((await worker.executeMetaJob(x.config,x.db)).status,"failed");
 assert.equal(fetchMock.mock.callCount(),0);
});
