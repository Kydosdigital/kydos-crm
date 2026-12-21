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

for (const name of ["sendInvoice", "sendRetainerLink", "sendProposal"]) {
  test(`${name} only marks success when the email was accepted`, () => {
    const f = fn(name);
    assert.match(f, /if \(!(?:r|sent)\.ok\) redirect\(/);
    assert.doesNotMatch(f, /\) return;/, "no silent returns");
  });
}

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

test("CSV import only counts rows that were actually saved", () => {
  const f = fn("importContacts");
  assert.match(f, /if \(error\) failed\+\+; else created\+\+;/);
  assert.match(f, /if \(error\) failed\+\+; else merged\+\+;/);
  assert.match(f, /&failed=\$\{failed\}/);
  assert.match(read("app/(app)/contacts/import/page.tsx"), /could not be saved/);
});

test("the unsubscribe page only confirms an opt-out that was stored", () => {
  const page = read("app/u/[contact]/page.tsx");
  assert.match(page, /const \{ error \} = await supabaseAdmin\(\)\.from\("contacts"\)\.update\(\{ email_opt_out: true \}\)/);
  assert.match(page, /saved = !error/);
  assert.match(page, /ok && !saved \?/);
});

test("Outlook sends honour email opt-out like the Resend path", () => {
  const outlook = read("lib/outlook.ts");
  assert.match(outlook, /if \(c\.email_opt_out\) throw new Error\("Contact opted out"\)/);
});
