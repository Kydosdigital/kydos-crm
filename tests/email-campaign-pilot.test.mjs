import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
const source=readFileSync(new URL("../lib/emailCampaignPilot.ts",import.meta.url),"utf8");
const code=stripTypeScriptTypes(source).replace(/^import .*;$/gm,"").replace(/^export /gm,"");
const ws="10000000-0000-0000-0000-000000000001";
const other="10000000-0000-0000-0000-000000000002";
const good=data=>({data,error:null});
function setup(options={}) {
  const calls=[],sends=[];
  const env={EMAIL_CAMPAIGN_PILOT_WORKSPACE_ID:ws,EMAIL_CAMPAIGN_PILOT_MODE:options.disabled?"disabled":"enabled"};
  const claim={id:"recipient",batch_id:"batch",workspace_id:options.foreign?other:ws,contact_id:"contact",destination_key:"test@example.invalid",claim_token:"token"};
  let claimed=false;
  const db={
    async rpc(name,args) {
      calls.push({name,args});
      if (name==="enqueue_pilot_email_campaign" || name==="enqueue_pilot_email_list_campaign") return good(ws);
      if (name==="preview_pilot_email_list") return good(3);
      if (name==="quarantine_pilot_email_claims") return good(0);
      if (name==="prepare_due_pilot_email_campaign") return good("batch");
      if (name==="claim_pilot_email_recipient") { if(claimed)return good([]);claimed=true;return good([claim]); }
      if (name==="preflight_pilot_email_recipient") return good(options.preflight??"ready");
      if(name==="release_paused_campaign_claim")return good(true);
      if(name==="defer_pilot_email_recipient")return good(true);
      if (name==="finish_pilot_email_recipient") return options.finishError?{data:null,error:{message:"unavailable"}}:good(true);
      throw Error("unexpected RPC");
    },
    from(table) {
      const q={name:table,filters:[]};calls.push(q);
      const chain={select(){return chain;},eq(k,v){q.filters.push([k,v]);return chain;},single(){return chain;},maybeSingle(){return chain;},then(resolve,reject){
        const data=table==="workspaces"?{id:ws}:table==="contacts"?{id:"contact",email:options.changed?"changed@example.invalid":"test@example.invalid",email_opt_out:false}:table==="campaign_batches"?{dispatch_key:"key",dispatch_subject:"subject",dispatch_body:"body",status:"prepared"}:null;
        return Promise.resolve(good(data)).then(resolve,reject);
      }};
      return chain;
    }
  };
  const api=new Function("supabaseAdmin","render","sendEmail","process",code+"\nreturn {processEmailPilot,emailPilotEnabled,enqueueEmailPilot,previewEmailPilotList};")(()=>db,v=>v,async (...args)=>{sends.push(args);if(options.throwSend)throw Error("connection lost");return options.result??{ok:true,providerId:"provider-id"};},{env});
  return { ...api,calls,sends };
}
const finish=h=>h.calls.find(c=>c.name==="finish_pilot_email_recipient");
test("disabled pilot makes no database or provider call",async()=>{const h=setup({disabled:true});assert.deepEqual(await h.processEmailPilot(),{enabled:false,processed:0,quarantined:0});assert.equal(h.calls.length,0);});
test("confirmed provider receipt finalises one recipient in the pilot workspace",async()=>{const h=setup();await h.processEmailPilot();assert.equal(h.sends.length,1);assert.equal(h.sends[0][4].requireReceipt,true);assert.equal(finish(h).args.p_result,"sent");assert.equal(finish(h).args.p_provider_id,"provider-id");assert.ok(h.calls.filter(c=>c.args).every(c=>c.args.p_workspace===ws));});
test("foreign claim is rejected before provider dispatch",async()=>{const h=setup({foreign:true});await assert.rejects(h.processEmailPilot(),/Invalid pilot claim/);assert.equal(h.sends.length,0);});
test("late opt-out or changed audience is excluded",async()=>{const h=setup({preflight:"excluded"});await h.processEmailPilot();assert.equal(h.sends.length,0);assert.equal(finish(h).args.p_result,"excluded");});
test("changed address from fetched contact is excluded even if preflight mocks ready",async()=>{const h=setup({changed:true});await h.processEmailPilot();assert.equal(h.sends.length,0);assert.equal(finish(h).args.p_result,"excluded");});
test("lost or cancelled claim never dispatches",async()=>{const h=setup({preflight:"lost"});await h.processEmailPilot();assert.equal(h.sends.length,0);assert.equal(finish(h),undefined);});
test("success without provider ID is unknown",async()=>{const h=setup({result:{ok:true}});await h.processEmailPilot();assert.equal(finish(h).args.p_result,"unknown");});
test("network error becomes unknown, not a replay",async()=>{const h=setup({throwSend:true});await h.processEmailPilot();assert.equal(h.sends.length,1);assert.equal(finish(h).args.p_result,"unknown");});
test("failed DB receipt does not resend",async()=>{const h=setup({finishError:true});await h.processEmailPilot();assert.equal(h.sends.length,1);assert.equal(finish(h).args.p_result,"sent");});
test("missing message audit record fails before a recognised send",async()=>{const h=setup({result:{ok:false,error:"message record unavailable"}});await h.processEmailPilot();assert.equal(finish(h).args.p_result,"failed");});

test("smart-list submission uses the tenant-scoped list RPC",async()=>{const h=setup();await h.enqueueEmailPilot(ws,{key:ws,listId:other,subject:"subject",body:"body",dueAt:null});assert.equal(h.calls[0].name,"enqueue_pilot_email_list_campaign");assert.equal(h.calls[0].args.p_list,other);assert.equal(h.calls[0].args.p_workspace,ws);assert.equal(h.sends.length,0);});
test("ambiguous audience or invalid list key cannot submit",async()=>{const h=setup();for(const request of [{tag:"t",listId:other},{listId:"bad"},{}]) await assert.rejects(h.enqueueEmailPilot(ws,{key:ws,subject:"subject",body:"body",dueAt:null,...request}),/exactly one/);assert.equal(h.calls.length,0);});
test("list preview cannot run in another or paused workspace",async()=>{const h=setup();assert.equal(await h.previewEmailPilotList(ws,other),3);await assert.rejects(h.previewEmailPilotList(other,other));const paused=setup({disabled:true});await assert.rejects(paused.previewEmailPilotList(ws,other));assert.equal(paused.calls.length,0);});

test("quota rejection defers known unsent claim instead of finalising or replaying",async()=>{const h=setup({result:{ok:false,error:"rate_limited_daily"}});await h.processEmailPilot();assert.equal(h.sends.length,1);assert.equal(finish(h),undefined);assert.equal(h.calls.find(x=>x.name==="defer_pilot_email_recipient").args.p_daily,true);});

test("paused preflight and final reservation requeue without marking a recipient sent or failed",async()=>{for(const options of [{preflight:"paused"},{result:{ok:false,error:"campaign_paused"}}]){const h=setup(options);await h.processEmailPilot();assert.equal(h.sends.length,options.preflight?0:1);assert.equal(finish(h),undefined);assert.equal(h.calls.find(x=>x.name==="release_paused_campaign_claim").args.p_channel,"email");}});
