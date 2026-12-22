import {test} from "node:test";import assert from "node:assert/strict";import {readFileSync} from "node:fs";import {stripTypeScriptTypes} from "node:module";
const msg="10000000-0000-0000-0000-000000000001";
function setup(route,verified=true,fail=false){
 const calls=[];
 const src=stripTypeScriptTypes(readFileSync(new URL(`../app/api/t/${route}/route.ts`,import.meta.url),"utf8")).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
 const api=new Function("supabaseAdmin","verifyClick","verifyOpen",src+"\nreturn GET;")(()=>({rpc:async(name,args)=>{calls.push({name,args});return {error:fail?{message:"unavailable"}:null};}}),()=>verified,()=>verified);
 return {calls,api};
}
test("signed click stores canonical URL and redirects without running a workflow",async()=>{
 const h=setup("c");const target="https://EXAMPLE.invalid/book";const res=await h.api(new Request(`https://crm.invalid/api/t/c?m=${msg}&u=${encodeURIComponent(target)}&s=sig`));assert.equal(res.status,302);assert.equal(res.headers.get("location"),"https://example.invalid/book");assert.equal(h.calls.length,1);assert.equal(h.calls[0].args.p_url,"https://example.invalid/book");assert.equal(h.calls[0].name,"record_email_engagement");
});
test("invalid signature or non-http target does not mutate engagement",async()=>{
 const h=setup("c",false);assert.equal((await h.api(new Request(`https://crm.invalid/api/t/c?m=${msg}&u=https://example.invalid&s=bad`))).status,404);assert.equal(h.calls.length,0);
 const h2=setup("c");assert.equal((await h2.api(new Request(`https://crm.invalid/api/t/c?m=${msg}&u=javascript:alert(1)&s=sig`))).status,404);assert.equal(h2.calls.length,0);
});
test("redirect remains usable if recording unavailable",async()=>{const h=setup("c",true,true);assert.equal((await h.api(new Request(`https://crm.invalid/api/t/c?m=${msg}&u=https://example.invalid&s=sig`))).status,302);});
test("unsigned pixel ignores event, signed pixel stores with empty-user-agent machine hint",async()=>{
 const h=setup("o",false);assert.equal((await h.api(new Request(`https://crm.invalid/api/t/o?m=${msg}&s=bad`))).status,200);assert.equal(h.calls.length,0);
 const h2=setup("o");const res=await h2.api(new Request(`https://crm.invalid/api/t/o?m=${msg}&s=sig`));assert.equal(res.headers.get("content-type"),"image/gif");assert.equal(h2.calls[0].args.p_machine_hint,true);assert.equal(h2.calls[0].args.p_kind,"opened");
});
test("UTM redirect preserves workflow's original link signal and rejects a different origin",async()=>{
 const target="https://example.invalid/book",dest=target+"?utm_source=kydos_crm";
 const h=setup("c");const res=await h.api(new Request(`https://crm.invalid/api/t/c?m=${msg}&u=${encodeURIComponent(target)}&d=${encodeURIComponent(dest)}&s=sig`));
 assert.equal(res.status,302);assert.equal(res.headers.get("location"),dest);assert.equal(h.calls[0].args.p_url,target);
 const foreign=setup("c");assert.equal((await foreign.api(new Request(`https://crm.invalid/api/t/c?m=${msg}&u=${encodeURIComponent(target)}&d=https://foreign.invalid/book&s=sig`))).status,404);assert.equal(foreign.calls.length,0);
});
