// Static tenant-isolation gate for server actions. Run: node --test tests/workspace-scoping.test.mjs
// RLS lets a person reach every workspace they belong to, not only the one they have open, and the
// service-role client bypasses RLS entirely. So every update and delete in a server action must also
// filter by the active workspace. This is a source-level check, not a substitute for a two-workspace staging test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");

/** Each `.update(` or `.delete(` call with the rest of its statement, up to the terminating semicolon at depth 0. */
function writeStatements(text) {
  const out = [];
  const re = /\.(update|delete)\(/g;
  let m;
  while ((m = re.exec(text))) {
    let depth = 0, i = m.index, end = text.length;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (ch === "(" || ch === "{" || ch === "[") depth++;
      else if (ch === ")" || ch === "}" || ch === "]") depth--;
      else if (ch === ";" && depth <= 0) { end = i; break; }
    }
    const start = text.lastIndexOf("\n", m.index) + 1;
    const line = text.slice(0, m.index).split("\n").length;
    out.push({ line, statement: text.slice(start, end + 1).trim() });
  }
  return out;
}

const scoped = (s) => /\.eq\(\s*["']workspace_id["']\s*,\s*ws\.id\s*\)/.test(s) || /\.eq\(\s*["']id["']\s*,\s*ws\.id\s*\)/.test(s);

test("every update and delete in app/actions.ts is filtered by the active workspace", () => {
  const writes = writeStatements(src);
  assert.ok(writes.length > 40, `expected many write statements, found ${writes.length}`);
  const unscoped = writes.filter((w) => !scoped(w.statement));
  assert.deepEqual(unscoped.map((w) => `app/actions.ts:${w.line} ${w.statement.slice(0, 140)}`), []);
});

test("deal moves only accept a stage from the active workspace", () => {
  const fn = src.match(/export async function moveOpportunity[\s\S]*?\n\}/)[0];
  assert.match(fn, /from\("stages"\)[^;]*\.eq\("workspace_id", ws\.id\)/);
  assert.match(fn, /if \(!stage\) return;/);
  assert.match(fn, /pipeline_id: stage\.pipeline_id/);
});

test("new deals only accept a stage from the active workspace", () => {
  const fn = src.match(/export async function createOpportunity[\s\S]*?\n\}/)[0];
  assert.match(fn, /from\("stages"\)[^;]*\.eq\("workspace_id", ws\.id\)/);
});

test("records loaded before sending a message are scoped to the active workspace", () => {
  for (const name of ["sendRetainerLink", "sendProposal"]) {
    const fn = src.match(new RegExp(`export async function ${name}[\\s\\S]*?\\n\\}`))[0];
    const reads = fn.match(/\.from\("(?:invoices|retainers|proposals|contacts)"\)\.select\([^;]*;/g) ?? [];
    assert.ok(reads.length >= 2, `${name} should load its record and the contact`);
    for (const r of reads) assert.ok(scoped(r), `${name}: ${r}`);
  }
});

test("sending an invoice loads its records and writes within the active workspace", () => {
  // Invoice sending moved to lib/accounting.ts with the accounting rework (#103).
  const acct = readFileSync(new URL("../lib/accounting.ts", import.meta.url), "utf8");
  const fn = acct.match(/export async function sendDocument[\s\S]*?\n\}/)[0];
  const reads = fn.match(/\.from\("(?:invoices|contacts)"\)\.select\([^;]*;/g) ?? [];
  assert.ok(reads.length >= 2, "sendDocument should load the invoice and the contact");
  for (const r of reads) assert.ok(scoped(r), r);
  const writes = fn.match(/\.from\("invoices"\)\.update\([^;]*;/g) ?? [];
  assert.ok(writes.length >= 1);
  for (const w of writes) assert.ok(scoped(w), w);
});

test("approving an agent draft checks the draft belongs to the active workspace", () => {
  const fn = src.match(/export async function approveDraft[\s\S]*?\n\}/)[0];
  assert.match(fn, /from\("agent_drafts"\)\.select\("id[^"]*"\)\.eq\("id", id\)\.eq\("workspace_id", ws\.id\)/);
});

test("contact detail and inbox thread reads are filtered to the active workspace", async () => {
  const { readFileSync } = await import("node:fs");
  const contact = readFileSync(new URL("../app/(app)/contacts/[id]/page.tsx", import.meta.url), "utf8");
  for (const table of ["messages", "notes", "tasks", "bookings", "call_logs", "message_events"]) {
    const re = new RegExp(`from\\("${table}"\\)\\.select\\("\\*"\\)\\.eq\\("contact_id", id\\)\\.eq\\("workspace_id", ws\\.id\\)`);
    assert.match(contact, re, `${table} read on the contact page must be workspace scoped`);
  }
  const inbox = readFileSync(new URL("../app/(app)/inbox/page.tsx", import.meta.url), "utf8");
  assert.match(inbox, /from\("messages"\)\.select\("\*"\)\.eq\("workspace_id", ws\.id\)\.eq\("contact_id", selected\)/);
});
