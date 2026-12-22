// Source-level gate: actions must not report success when nothing happened.
// The toast host shows a success toast for any server action that returns without redirecting, so a failed
// send or save has to redirect with ?error= instead of returning quietly. Run: node --test tests/honest-action-feedback.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const actions = read("app/actions.ts");
const fn = (name) => {
  const m = actions.match(new RegExp(`export async function ${name}\\([\\s\\S]*?\\n\\}`));
  assert.ok(m, `${name} must exist`);
  return m[0];
};

test("sending a message reports provider failures instead of 'Message sent'", () => {
  const f = fn("sendMessage");
  for (const call of ["sendFromOutlook(", "sendEmail(", "sendSocialDM(", "sendSms("]) assert.match(f, new RegExp(`r = await [^;]*${call.replace("(", "\\(")}`), `${call} result must be kept`);
  assert.match(f, /if \(!r\.ok\) \{[\s\S]*?redirect\(`\$\{back\}error=/);
  assert.doesNotMatch(f, /if \(!body\) return;|if \(!c\) return;/, "no silent returns");
  assert.match(f, /CHANNELS\.includes\(channel\)/, "unknown channels are refused");
});

test("the inbox composer returns failures to the inbox and shows them", () => {
  const inbox = read("app/(app)/inbox/page.tsx");
  assert.match(inbox, /name="back" value="inbox"/);
  assert.match(inbox, /\{error && <Alert tone="danger">\{error\}<\/Alert>\}/);
});

for (const name of ["sendRetainerLink", "sendProposal"]) {
  test(`${name} only marks success when the email was accepted`, () => {
    const f = fn(name);
    assert.match(f, /if \(!(?:r|sent)\.ok\) redirect\(/);
    assert.doesNotMatch(f, /\) return;/, "no silent returns");
  });
}

test("emailing an invoice only marks success when the email was accepted", () => {
  // Invoice sending moved out of app/actions.ts with the accounting rework (#103).
  const f = read("app/(app)/invoices/actions.ts").match(/export async function emailDocument\([\s\S]*?\n\}/);
  assert.ok(f, "emailDocument must exist");
  assert.match(f[0], /if \(!r\.ok\) fail\(/);
  assert.match(f[0], /done\(/);
  assert.doesNotMatch(f[0], /\) return;/, "no silent returns");
  const send = read("lib/accounting.ts").match(/export async function sendDocument\([\s\S]*?\n\}/)[0];
  assert.match(send, /if \(!r\.ok\) return \{ ok: false/, "a refused email must not mark the invoice sent");
});

test("approving an agent draft surfaces a failed send", () => {
  assert.match(fn("approveDraft"), /const r = await sendDraft\([\s\S]*?if \(!r\.ok\) redirect\("\/agent\?error="/);
  assert.match(read("app/(app)/agent/page.tsx"), /\{error && <Alert tone="danger">\{error\}<\/Alert>\}/);
});

test("saves check the database result before the success toast", () => {
  const cases = {
    updateSettings: "/settings?error=",
    addNote: "?error=",
    createAutomation: "/automations?error=",
    saveTemplate: "/templates?error=",
    saveSnippet: "/snippets?error=",
    saveKnowledge: "/knowledge?error=",
    savePost: "/calendar?error=",
  };
  for (const [name, target] of Object.entries(cases)) {
    const f = fn(name);
    assert.ok(/const \{ error \} = /.test(f) || /if \(!a\) redirect/.test(f), `${name} must read the result`);
    assert.ok(f.includes(target), `${name} must redirect to ${target} on failure`);
  }
  for (const page of ["templates", "snippets", "knowledge", "automations"]) {
    assert.match(read(`app/(app)/${page}/page.tsx`), /\{error && <Alert tone="danger">\{error\}<\/Alert>\}/, `${page} must show ?error=`);
  }
});

test("CSV import is reviewed, atomic and only reports committed counts", () => {
  const f = fn("importContacts");
  assert.ok(f.indexOf("validImportReviewToken(ws.id") < f.indexOf('rpc("commit_reviewed_contact_import"'));
  assert.match(f, /if\(error\|\|!data/);
  assert.match(f, /done=\$\{result.created\}/);
  assert.match(fn("previewContactImport"), /inspect_contact_import/);
  assert.doesNotMatch(fn("previewContactImport"), /commit_reviewed_contact_import/);
  assert.match(read("app/(app)/contacts/import/page.tsx"), /could not be saved/);
});

test("the unsubscribe page is read-only and the POST only confirms a stored opt-out", () => {
 const page=read("app/u/[contact]/page.tsx");
 const route=read("app/api/unsubscribe/[contact]/route.ts");
 assert.doesNotMatch(page,/supabaseAdmin|\.update\(|\.rpc\(/);
 assert.match(route,/rpc\("unsubscribe_marketing_contact"/);
 assert.match(route,/if\(error\)return new Response/);
 assert.match(route,/if\(data!==true\)return new Response/);
 assert.ok(route.indexOf("if(data!==true)")<route.indexOf("You have been unsubscribed"));
});

test("Outlook sends honour email opt-out like the Resend path", () => {
  const outlook = read("lib/outlook.ts");
  assert.match(outlook, /if \(c\.email_opt_out\) throw new Error\("Contact opted out"\)/);
});

test("every server action that writes either checks the result or fails loudly through must()", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
  // enrolList and bulkEnrol are rewritten by the open tenant-scoping PR (#16); leave them to it.
  const allowed = new Set(["enrolList", "bulkEnrol"]);
  const silent = [];
  for (const chunk of src.split(/\nexport async function /).slice(1)) {
    const name = chunk.split("(")[0];
    if (allowed.has(name) || !/\.(delete|update|insert|upsert)\(/.test(chunk)) continue;
    if (!/must\(await |\berror\b/.test(chunk)) silent.push(name);
  }
  assert.deepEqual(silent, [], `actions that ignore write errors: ${silent.join(", ")}`);
});

test("must() throws on a failed write so the toast reports failure, and the app has an error boundary", async () => {
  const { readFileSync, existsSync } = await import("node:fs");
  const src = readFileSync(new URL("../app/actions.ts", import.meta.url), "utf8");
  assert.match(src, /function must<T extends \{ error: \{ message\?: string \} \| null \}>\(result: T\): T \{\n  if \(result\.error\) \{/);
  assert.match(src, /throw new Error\("That change could not be saved\."\)/);
  const boundary = new URL("../app/(app)/error.tsx", import.meta.url);
  assert.ok(existsSync(boundary));
  const ui = readFileSync(boundary, "utf8");
  assert.match(ui, /^"use client";/);
  assert.match(ui, /it was not saved/);
  assert.doesNotMatch(ui, /error\.message|\.message\}/, "the boundary must not echo internal error messages");
});

