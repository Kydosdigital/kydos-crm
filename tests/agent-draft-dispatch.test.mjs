import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {stripTypeScriptTypes} from "node:module";
const code=stripTypeScriptTypes(readFileSync(new URL("../lib/agent.ts",import.meta.url),"utf8")).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const ws={id:"workspace",name:"Synthetic"}; 
function setup(opts={}) {
 let claimed=false;const calls=[],sends=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});if(name==="claim_agent_draft"){if(claimed||opts.blocked)return {data:[],error:null};claimed=true;return {data:[{workspace_id:ws.id,contact_id:"contact",dispatch_token:"token",channel:"email",subject:"subject",body:"body"}],error:null};}if(name==="marketing_dispatch_allowed")return {data:!opts.suppressed,error:null};return {data:!opts.finalLost,error:null};},from(table){const q={select(){return q},eq(){return q},single(){return q},maybeSingle(){return q},then(resolve){return Promise.resolve({data:table==="contacts"?{email:"test@example.invalid",email_opt_out:!!opts.optOut}:null,error:null}).then(resolve)}};return q;}};
 const send=async(...args)=>{sends.push(args);if(opts.throwSend)throw Error("lost");return opts.result??{ok:true};};
 const fn=new Function("supabaseAdmin","sendEmail","sendSms","sendFromOutlook","sendWhatsAppText",code+"\nreturn sendDraft;")(()=>db,send,send,send,send);
 return {fn,calls,sends};
}
test("two approval calls only claim once",async()=>{const h=setup();const a=await Promise.all([h.fn(ws,"draft"),h.fn(ws,"draft")]);assert.equal(a.filter(x=>x.ok).length,1);assert.equal(h.sends.length,1);assert.equal(h.calls.find(c=>c.name==="finish_agent_draft").args.p_result,"sent");});
test("rejected claim never sends",async()=>{const h=setup({blocked:true});assert.equal((await h.fn(ws,"draft")).ok,false);assert.equal(h.sends.length,0);});
test("late opt out is blocked before provider",async()=>{const h=setup({optOut:true});await h.fn(ws,"draft");assert.equal(h.sends.length,0);assert.equal(h.calls.at(-1).args.p_result,"failed");});
test("uncertain provider errors are not replayed",async()=>{const h=setup({throwSend:true});await h.fn(ws,"draft");await h.fn(ws,"draft");assert.equal(h.sends.length,1);assert.equal(h.calls.find(c=>c.name==="finish_agent_draft").args.p_result,"unknown");});
test("edited approval payload is atomic",async()=>{const h=setup();await h.fn(ws,"draft",{edits:{subject:"new subject",body:"new body"}});assert.deepEqual(h.calls[0].args,{p_workspace:ws.id,p_draft:"draft",p_auto:false,p_edit:true,p_subject:"new subject",p_body:"new body"});});

test("marketing protection blocks agent before provider",async()=>{const h=setup({suppressed:true});await h.fn(ws,"draft");assert.equal(h.sends.length,0);assert.equal(h.calls.at(-1).args.p_result,"failed");});
