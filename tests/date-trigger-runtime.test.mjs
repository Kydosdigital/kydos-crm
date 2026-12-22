import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const source=readFileSync(new URL("../lib/scheduled.ts",import.meta.url),"utf8");
const code=stripTypeScriptTypes(source).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
test("date scheduler uses only scoped RPC and counts confirmed enrolments",async()=>{
  const calls=[];
  const fn=new Function("supabaseAdmin",code+"\nreturn processDateTriggers;")(()=>({rpc:async (...args)=>{calls.push(args);return {data:[{automation_id:"a",enrolled:3,failed:false},{automation_id:"b",enrolled:0,failed:true}],error:null};}}));
  assert.equal(await fn(),3);assert.deepEqual(calls,[["process_due_date_triggers"]]);
});
test("date scheduler fails closed when scoped RPC unavailable",async()=>{
 const fn=new Function("supabaseAdmin",code+"\nreturn processDateTriggers;")(()=>({rpc:async()=>({data:null,error:{message:"unavailable"}})}));
 await assert.rejects(fn(),/could not be verified/);
});
