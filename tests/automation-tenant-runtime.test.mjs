import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../lib/automation.ts", import.meta.url), "utf8");
const code = stripTypeScriptTypes(source).replace(/^import .*;$/gm, "").replace(/^export /gm, "");
const run = { id: "run-a", workspace_id: "a", contact_id: "contact-a", automation_id: "auto-a", step_position: 0, started_at: "2026-01-01", context: null, claim_token: "token-a" };
const good = data => ({ data, error: null });
function setup(overrides = {}, sendResult = { ok: true }, notifyFails = false) {
  const queries = [], sends = [], enrolments = [];
  const claimedRuns = (overrides.automation_runs?.data ?? [run]);
  const rpcCalls = [];
  const db = { async rpc(name, params) {
    rpcCalls.push({name, params: params ? structuredClone(params) : undefined});
    if (name === "expire_stale_automation_claims") return overrides.expire ?? good([]);
    if (name === "claim_due_automation_runs") {
      if (overrides.claimError) return {data:null,error:{message:"RPC unavailable"}};
      return good(claimedRuns.filter(r => !params.p_exclude_ids.includes(r.id)).slice(0,1));
    }
    if(name==="mutate_workflow_tags"||name==="stop_waiting_workflows")return good(1);
    if(name==="finish_workflow_with_cleanup")return good(true);
    if(name==="marketing_workflow_allowed")return overrides.protectionResult??good(true);
    throw Error("unknown RPC");
  }, from(table) {
    const q = { table, filters: [], op: "read" }; queries.push(q);
    const chain = { select() { return chain; }, eq(k,v) { q.filters.push([k,v]); return chain; }, gte() { return chain; }, gt(k,v) { q.filters.push([k,v]); return chain; }, lte() { return chain; }, order() { return chain; }, limit() { return chain; }, maybeSingle() { return chain; }, single() { return chain; }, insert(v) { q.op = "insert"; q.value = v; return chain; }, update(v) { q.op = "update"; q.value = v; return chain; }, then(resolve,reject) {
      const defaults = { contacts: good({ id: run.contact_id }), workspaces: good({ id: "a", name: "A" }), automations: good({ id: run.automation_id, active: true }), automation_steps: good({ type: "send_email", config: {} }), email_templates: good({subject:"Saved subject",body:"Saved body"}), automation_runs: good([run]), bookings: good(null), messages: { count: 0, error: null } };
      const result = q.op === "update" ? (overrides.releaseLost ? good(null) : good({id:"run-a"})) : q.op === "insert" ? good(null) : table === "automation_runs" ? (overrides.claimLost ? good(null) : good({id:"run-a"})) : (overrides[table] ?? defaults[table]);
      return Promise.resolve(result).then(resolve,reject);
    }};
    return chain;
  }};
  const api = new Function("supabaseAdmin","baseRender","unsubToken","sendEmail","sendSms","sendWhatsAppTemplate","notifyOwner","enrolAutomationOnce", code + "\nreturn {fireTrigger,processDueRuns};")(
    () => db, value => value, () => "test", ...Array.from({length:3}, () => async (...v) => { sends.push(v); return sendResult; }), async () => { if (notifyFails) throw new Error("notify failed"); }, async (...args)=>{enrolments.push(args);return {id:"run",created:true};});
  return { ...api, queries, sends, rpcCalls,enrolments };
}
const has = (q,k,v) => q.filters.some(([key,value]) => key === k && value === v);

test("trigger rejects a contact outside the tenant before enrolment", async () => {
  const h = setup({ contacts: good(null) });
  await assert.rejects(h.fireTrigger("a","foreign",{ type: "contact_created" }), /outside/);
  assert.equal(h.queries.length, 1);
  assert.ok(has(h.queries[0],"workspace_id","a"));
});
test("runner rejects mismatched automation parent before sending", async () => {
  const h = setup({ automations: good(null) });
  await h.processDueRuns();
  assert.equal(h.sends.length, 0);
  const write = h.queries.find(q => q.op === "update");
  assert.equal(write.value.status, "failed");
  assert.ok(has(write,"workspace_id","a"));
});
test("paused automation releases lease without advancing", async () => {
  const h = setup({ automations: good({ id: "auto-a", active: false }) });
  await h.processDueRuns();
  assert.equal(h.sends.length, 0);
  assert.equal(h.queries.find(q => q.op === "update").value.status, undefined);
  assert.equal(h.queries.find(q => q.op === "update").value.claim_token, null);
});
test("step and automation must be scoped for a valid run", async () => {
  const h = setup();
  await h.processDueRuns();
  assert.equal(h.sends.length, 1);
  for (const name of ["automation_steps","contacts","automations"]) assert.ok(has(h.queries.find(q => q.table === name),"workspace_id","a"));
  assert.ok(has(h.queries.find(q => q.op === "update"),"workspace_id","a"));
});
test("a negated condition never treats a database failure as false", async () => {
  const h = setup({ automation_steps: good({ type: "skip_if", config: { cond: "!replied" } }), messages: { count: null, error: { message: "denied" } } });
  await h.processDueRuns();
  assert.equal(h.queries.find(q => q.op === "update").value.status,"failed");
  assert.ok(has(h.queries.find(q => q.table === "messages"),"workspace_id","a"));
});
test("a foreign booking cannot be read or used", async () => {
  const h = setup({ automation_runs: good([{...run,context:{booking_id:"foreign"}}]) });
  await h.processDueRuns();
  assert.equal(h.sends.length,0);
  const booking = h.queries.find(q => q.table === "bookings");
  assert.ok(has(booking,"workspace_id","a"));
  assert.ok(has(booking,"contact_id","contact-a"));
  assert.equal(h.queries.find(q => q.op === "update").value.status,"failed");
});

for (const type of ["send_email","send_sms","send_whatsapp"]) {
  test(type + " provider failure stops the run without advancing", async () => {
    const h = setup({ automation_steps: good({ type, config: {} }) }, {ok:false,error:"no sender"});
    await h.processDueRuns();
    assert.equal(h.sends.length,1);
    const write = h.queries.find(q => q.op === "update");
    assert.equal(write.value.status,"failed");
    assert.equal(write.value.step_position,undefined);
  });
}
test("explicit opt-out skips without calling the step delivered", async () => {
  const h = setup({}, {ok:false,error:"blocked"});
  await h.processDueRuns();
  assert.equal(h.queries.find(q => q.op === "update").value.step_position,1);
});
test("owner notification error does not stop remaining runs", async () => {
  const h = setup({ automation_runs: good([run,{...run,id:"run-b"}]) }, {ok:false,error:"provider declined"}, true);
  assert.equal(await h.processDueRuns(),2);
  assert.equal(h.queries.filter(q => q.op === "update" && q.value.status === "failed").length,2);
});

test("unavailable atomic RPC never falls back to unclaimed execution", async () => {
  const h = setup({claimError:true});
  await assert.rejects(h.processDueRuns(),/database operation failed/);
  assert.equal(h.sends.length,0);
  assert.equal(h.queries.length,0);
});
test("fenced release uses workspace, status, token and expiry", async () => {
  const h = setup();
  await h.processDueRuns();
  const update = h.queries.find(q => q.op === "update");
  assert.ok(has(update,"workspace_id","a"));
  assert.ok(has(update,"claim_token","token-a"));
  assert.ok(has(update,"status","active"));
  assert.ok(update.filters.some(([k]) => k === "claim_expires_at"));
  assert.equal(update.value.claim_token,null);
  assert.deepEqual(h.rpcCalls.filter(q=>q.name==="claim_due_automation_runs").map(q=>q.params.p_exclude_ids),[[],["run-a"]]);
});
test("lost claim before provider call never sends", async () => {
  const h = setup({claimLost:true,releaseLost:true});
  await h.processDueRuns();
  assert.equal(h.sends.length,0);
});
test("unknown release after accepted provider call is not replayed", async () => {
  const h = setup({releaseLost:true});
  await h.processDueRuns();
  assert.equal(h.sends.length,1);
  assert.equal(h.queries.filter(q=>q.op==="update").length,2);
});
test("wait-until success advances and clears wait in one fenced update", async () => {
  const h = setup({automation_steps:good({type:"wait_until",config:{cond:"!replied"}})});
  await h.processDueRuns();
  const updates=h.queries.filter(q=>q.op==="update");
  assert.equal(updates.length,1);
  assert.equal(updates[0].value.wait_started_at,null);
  assert.equal(updates[0].value.step_position,1);
});

test("trigger enrolment delegates to the same atomic function with daily dedupe",async()=>{
  const h=setup({automations:good([{id:"auto-a",trigger_config:{}}])});
  await h.fireTrigger("a","contact-a",{type:"email_opened"});
  assert.deepEqual(h.enrolments,[["a","auto-a","contact-a",{},true]]);
  assert.equal(h.queries.filter(q=>q.table==="automation_runs").length,0);
});
test("booking trigger retains explicit booking context",async()=>{
  const h=setup({automations:good([{id:"auto-a",trigger_config:{}}])});
  await h.fireTrigger("a","contact-a",{type:"booking_created"},{booking_id:"booking-a"});
  assert.deepEqual(h.enrolments,[["a","auto-a","contact-a",{booking_id:"booking-a"},false]]);
});

test("reply scope filters both campaign membership and exact reply action",async()=>{
 const autos=good([{id:"auto-a",trigger_config:{require_tags:["audience"],exclude_tags:["client"],reply_channel:"whatsapp",reply_text:"Yes please"}},{id:"other",trigger_config:{require_tags:["other"]}}]);
 const h=setup({contacts:good({id:"contact-a",tags:["audience"]}),automations:autos});
 await h.fireTrigger("a","contact-a",{type:"reply_received"},{channel:"email",reply_text:"Yes please"});
 await h.fireTrigger("a","contact-a",{type:"reply_received"},{channel:"whatsapp",reply_text:"not yes"});
 assert.equal(h.enrolments.length,0);
 await h.fireTrigger("a","contact-a",{type:"reply_received"},{channel:"whatsapp",reply_text:" YES PLEASE "});
 assert.equal(h.enrolments.length,1);assert.equal(h.enrolments[0][1],"auto-a");
});
test("click URL filters do not trigger on an unrelated destination",async()=>{
 const h=setup({automations:good([{id:"auto-a",trigger_config:{click_url:"https://example.invalid/yes"}}])});
 await h.fireTrigger("a","contact-a",{type:"email_clicked"},{url:"https://example.invalid/no"});
 await h.fireTrigger("a","contact-a",{type:"email_clicked"},{url:"https://example.invalid/yes"});
 assert.equal(h.enrolments.length,1);
});
test("exit rules and cleanup prevent an outgoing step",async()=>{
 const h=setup({contacts:good({id:"contact-a",tags:["client"]}),automations:good({id:"auto-a",active:true,trigger_config:{exclude_tags:["client"],cleanup_tag:"active"}})});
 await h.processDueRuns();assert.equal(h.sends.length,0);
 assert.equal(h.rpcCalls.find(c=>c.name==="finish_workflow_with_cleanup").params.p_status,"stopped");
});
test("reply guard stops a due step before provider",async()=>{
 const h=setup({automations:good({id:"auto-a",active:true,trigger_config:{stop_on_reply:true}}),messages:{count:1,error:null}});
 await h.processDueRuns();assert.equal(h.sends.length,0);assert.equal(h.queries.find(q=>q.op==="update").value.status,"stopped");
});
test("workflow tag mutations delegate transactionally",async()=>{
 const h=setup({automation_steps:good({type:"remove_tag",config:{tag:"active"}})});
 await h.processDueRuns();assert.deepEqual(h.rpcCalls.find(c=>c.name==="mutate_workflow_tags").params,{p_workspace:"a",p_contact:"contact-a",p_add:[],p_remove:["active"]});
});

test("saved template is loaded in correct tenant and email has run attribution",async()=>{
 const h=setup({automation_steps:good({type:"send_email_template",config:{template:"Saved"}})});
 await h.processDueRuns();
 assert.equal(h.sends.length,1);
 assert.equal(h.sends[0][2],"Saved subject");assert.equal(h.sends[0][3],"Saved body");
 assert.deepEqual(h.sends[0][4],{requireReceipt:true,marketingMode:"live",automation:{runId:"run-a",stepPosition:0,workflowId:"auto-a"}});
 assert.ok(has(h.queries.find(q=>q.table==="email_templates"),"workspace_id","a"));
});
test("missing saved template never sends",async()=>{
 const h=setup({automation_steps:good({type:"send_email_template",config:{template:"Missing"}}),email_templates:good(null)});
 await h.processDueRuns();assert.equal(h.sends.length,0);
});
test("due task is created now and assigned only to an eligible workspace contact owner",async()=>{
 const h=setup({automation_steps:good({type:"create_task",config:{title:"Call lead",due_hours:0,assignee:"contact_owner"}}),contacts:good({id:"contact-a",owner_id:"staff-a"}),workspace_members:good({user_id:"staff-a",role:"member"})});
 await h.processDueRuns();const task=h.queries.find(q=>q.table==="tasks"&&q.op==="insert");assert.equal(task.value.assigned_to,"staff-a");assert.ok(Math.abs(Date.parse(task.value.due_at)-Date.now())<5000);assert.ok(has(h.queries.find(q=>q.table==="workspace_members"),"workspace_id","a"));
});
test("pipeline-specific opportunity creation scopes both lookup and duplicate check",async()=>{
 const h=setup({automation_steps:good({type:"create_opportunity",config:{title:"Lead",stage:"Contacted",pipeline:"Marketing"}}),pipelines:good({id:"pipeline-a"}),opportunities:good([]),stages:good({id:"stage-a",pipeline_id:"pipeline-a"})});
 await h.processDueRuns();assert.ok(has(h.queries.find(q=>q.table==="opportunities"&&q.op==="read"),"pipeline_id","pipeline-a"));assert.ok(has(h.queries.find(q=>q.table==="stages"),"pipeline_id","pipeline-a"));assert.equal(h.queries.find(q=>q.table==="opportunities"&&q.op==="insert").value.pipeline_id,"pipeline-a");
});
test("unknown explicit pipeline fails instead of moving another pipeline",async()=>{
 const h=setup({automation_steps:good({type:"move_stage",config:{stage:"Contacted",pipeline:"Not found"}}),pipelines:good(null)});await h.processDueRuns();assert.equal(h.queries.some(q=>q.table==="opportunities"),false);assert.equal(h.queries.find(q=>q.table==="automation_runs"&&q.op==="update").value.status,"failed");
});

test("reply and booking exit waiting runs before new trigger enrolments",async()=>{
 const h=setup({automations:good([])});
 await h.fireTrigger("a","contact-a",{type:"reply_received"},{channel:"email"});
 await h.fireTrigger("a","contact-a",{type:"booking_created"});
 assert.deepEqual(h.rpcCalls.filter(r=>r.name==="stop_waiting_workflows").map(r=>r.params),[{p_workspace:"a",p_contact:"contact-a",p_event:"reply_received"},{p_workspace:"a",p_contact:"contact-a",p_event:"booking_created"}]);
});

test("marketing suppression stops workflow before any provider or CRM action",async()=>{const h=setup({protectionResult:good(false)});await h.processDueRuns();assert.equal(h.sends.length,0);assert.equal(h.queries.find(q=>q.table==="automation_runs"&&q.op==="update").value.status,"stopped");});
test("test-only workflow requests test mode at the database and provider",async()=>{const h=setup({automations:good({id:"auto-a",active:true,trigger_config:{test_only:true}})});await h.processDueRuns();assert.equal(h.rpcCalls.find(x=>x.name==="marketing_workflow_allowed").params.p_test_only,true);assert.equal(h.sends[0][4].marketingMode,"test");});

test("quota rejection defers the same workflow step and does not mark it failed",async()=>{const h=setup({}, {ok:false,error:"rate_limited"});await h.processDueRuns();const write=h.queries.find(q=>q.table==="automation_runs"&&q.op==="update");assert.equal(write.value.status,undefined);assert.equal(write.value.step_position,undefined);assert.ok(Date.parse(write.value.next_run_at)>Date.now()+3500000);});
