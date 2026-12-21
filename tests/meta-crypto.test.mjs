import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
import {randomBytes,createHmac} from "node:crypto";
import {test} from "node:test";
import assert from "node:assert/strict";
// Run the actual TS helpers in Node; only Next's server-only sentinel is removed.
async function load(path){
 const src=readFileSync(new URL("../"+path,import.meta.url),"utf8").replace('import "server-only";',"");
 const js=stripTypeScriptTypes(src,{mode:"strip"});
 return import("data:text/javascript;base64,"+Buffer.from(js).toString("base64"));
}
const {sealToken,openToken,equalState,newState,discoverMeta}=await load("lib/meta-connection.ts");
const {verifyMetaSignedRequest}=await load("lib/meta-signed-request.ts");
test("token encryption is nondeterministic and bound to workspace/platform/ID",()=>{
 const key=randomBytes(32),encoded=sealToken(key,"workspace-a","facebook","123","synthetic-token");
 assert.notEqual(encoded,sealToken(key,"workspace-a","facebook","123","synthetic-token"));
 assert.equal(openToken(key,"workspace-a","facebook","123",encoded),"synthetic-token");
 assert.throws(()=>openToken(key,"workspace-b","facebook","123",encoded));
 assert.throws(()=>openToken(key,"workspace-a","instagram","123",encoded));
 assert.throws(()=>openToken(randomBytes(32),"workspace-a","facebook","123",encoded));
 assert.ok(equalState(newState(),newState())===false);
});
test("signed callback rejects wrong secret, modified payload and stale timestamp",()=>{
 const key="synthetic-secret",now=Date.now();
 const sign=(data)=>{const p=Buffer.from(JSON.stringify(data)).toString("base64url");return createHmac("sha256",key).update(p).digest("base64url")+"."+p;};
 const claims={algorithm:"HMAC-SHA256",user_id:"123",issued_at:Math.floor(now/1000)};
 const value=sign(claims);
 assert.equal(verifyMetaSignedRequest(value,key,now).userId,"123");
 assert.throws(()=>verifyMetaSignedRequest(value,"wrong-secret",now));
 assert.throws(()=>verifyMetaSignedRequest(value+"x",key,now));
 assert.throws(()=>verifyMetaSignedRequest(sign({...claims,issued_at:Math.floor(now/1000)-8*86400}),key,now));
});
test("provider discovery returns only content-capable pages and linked eligible Instagram",async(t)=>{
 const key=randomBytes(32),c={appId:"1",secret:"secret",configId:"2",key,workspace:"wk",origin:"https://example.com",callback:"https://example.com/callback",version:"v27.0"};
 t.mock.method(globalThis,"fetch",async(url)=>{
  const u=new URL(url);assert.equal(u.origin,"https://graph.facebook.com");
  if(u.pathname.endsWith("oauth/access_token"))return Response.json({access_token:"synthetic-user"});
  if(u.pathname.endsWith("/me/permissions"))return Response.json({data:["pages_show_list","pages_read_engagement","pages_manage_posts","instagram_basic","instagram_content_publish"].map(permission=>({permission,status:"granted"}))});
  if(u.pathname.endsWith("/me/accounts"))return Response.json({data:[{id:"123",name:"Test Page",access_token:"synthetic-page",tasks:["CREATE_CONTENT"],instagram_business_account:{id:"456",username:"test"}},{id:"222",name:"Read Only",access_token:"other",tasks:["ANALYZE"]}]});
  return Response.json({id:"987"});
 });
 const result=await discoverMeta(c,"synthetic-code");
 assert.equal(result.providerUserId,"987");
 assert.equal(result.candidates.length,2);
 assert.deepEqual(result.candidates.map(x=>x.platform),["facebook","instagram"]);
 assert.equal(openToken(key,"wk","instagram","456",result.candidates[1].encrypted_token),"synthetic-page");
});
