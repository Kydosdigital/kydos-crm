import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";

const source = readFileSync(new URL("../lib/automation.ts", import.meta.url), "utf8");
const code = stripTypeScriptTypes(source).replace(/^import .*;$/gm, "").replace(/^export /gm, "");
const run = { id: "run-a", workspace_id: "a", contact_id: "contact-a", automation_id: "auto-a", step_position: 0, started_at: "2026-01-01", context: null };
const good = data => ({ data, error: null });
function setup(overrides = {}, sendResult = { ok: true }, notifyFails = false) {
  const queries = [], sends = [];
  const db = { from(table) {
    const q = { table, filters: [], op: "read" }; queries.push(q);
    const chain = { select() { return chain; }, eq(k,v) { q.filters.push([k,v]); return chain; }, gte() { return chain; }, lte() { return chain; }, order() { return chain; }, limit() { return chain; }, maybeSingle() { return chain; }, single() { return chain; }, insert(v) { q.op = "insert"; q.value = v; return chain; }, update(v) { q.op = "update"; q.value = v; return chain; }, then(resolve,reject) {
      const defaults = { contacts: good({ id: run.contact_id }), workspaces: good({ id: "a", name: "A" }), automations: good({ id: run.automation_id, active: true }), automation_steps: good({ type: "send_email", config: {} }), automation_runs: good([run]), bookings: good(null), messages: { count: 0, error: null } };
      const result = q.op !== "read" ? good(null) : (overrides[table] ?? defaults[table]);
      return Promise.resolve(result).then(resolve,reject);
    }};
    return chain;
  }};
  const api = new Function("supabaseAdmin","baseRender","unsubToken","sendEmail","sendSms","sendWhatsAppTemplate","notifyOwner", code + "\nreturn {fireTrigger,processDueRuns};")(
    () => db, value => value, () => "test", ...Array.from({length:3}, () => async (...v) => { sends.push(v); return sendResult; }), async () => { if (notifyFails) throw new Error("notify failed"); });
  return { ...api, queries, sends };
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
test("inactive automation stops without sending", async () => {
  const h = setup({ automations: good({ id: "auto-a", active: false }) });
  await h.processDueRuns();
  assert.equal(h.sends.length, 0);
  assert.equal(h.queries.find(q => q.op === "update").value.status, "stopped");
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
