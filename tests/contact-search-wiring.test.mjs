import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const page = source("app/(app)/contacts/page.tsx");
const exportRoute = source("app/api/contacts/export/route.ts");

test("contact listing and CSV export use identical safe search semantics", () => {
  assert.match(page, /contactSearchOrFilter\(term\)/);
  assert.match(exportRoute, /contactSearchOrFilter\(q\)/);
  assert.match(page, /\.eq\("workspace_id", ws\.id\)/);
  assert.match(exportRoute, /\.eq\("workspace_id", active\.id\)/);
  assert.match(page, /query = query\.or\(searchFilter\)/);
  assert.match(exportRoute, /query = query\.or\(searchFilter\)/);
});

test("search/tag inputs and pagination are bounded on the contacts page", () => {
  assert.match(page, /normaliseContactSearch\(q\)/);
  assert.match(page, /normaliseContactTag\(tag\)/);
  assert.match(page, /const pg = contactPage\(page\)/);
  assert.match(page, /name="q"[^>]*maxLength=\{100\}/);
  assert.match(page, /name="tag"[^>]*maxLength=\{80\}/);
});

test("database read failures never masquerade as an empty contact list or CSV", () => {
  assert.match(page, /error: contactsError/);
  assert.match(page, /contactsError && <Alert tone="danger">Could not load contacts/);
  assert.match(page, /!contactsError && rows\.length === 0/);
  assert.match(exportRoute, /if \(error \|\| !data\) return new Response\("Could not export contacts", \{ status: 503 \}\)/);
});

test("export retains authentication and client role restrictions", () => {
  assert.match(exportRoute, /if \(!u\.user\) return new Response\("Sign in first", \{ status: 401 \}\)/);
  assert.match(exportRoute, /currentRole\(active\.id\)\) === "client"/);
  assert.match(exportRoute, /return new Response\("Not available to client logins", \{ status: 403 \}\)/);
});


test("contact page caps pagination navigation to the enforced 10,000-page limit", () => {
  assert.match(page, /const pages = Math\.min\(10_000, Math\.max\(1, Math\.ceil\(total \/ SIZE\)\)\)/);
  assert.match(page, /pg > pages\) redirect/);
  assert.match(page, /pg < pages && <Link/);
});
