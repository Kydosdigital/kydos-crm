import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const route = readFileSync(new URL("../app/api/forms/[slug]/route.ts", import.meta.url), "utf8");
const hosted = readFileSync(new URL("../app/f/form/[slug]/client.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../app/(app)/settings/page.tsx", import.meta.url), "utf8");

test("hosted and embedded forms use the same honeypot key as the API", () => {
  for (const source of [route, hosted, settings]) assert.match(source, /kd_hp_contact/);
  assert.match(route, /if \(f\[HONEYPOT_FIELD\] !== undefined/);
  assert.match(route, /return Response\.json\(\{ ok: true \}/);
  assert.ok(route.indexOf("if (f[HONEYPOT_FIELD]") < route.indexOf("const db = supabaseAdmin()"), "bot path must not open a privileged database client");
});

test("handler bounds both declared and actual payload size before parsing JSON", () => {
  assert.match(route, /MAX_BODY_BYTES = 16 \* 1024/);
  assert.match(route, /declared > MAX_BODY_BYTES/);
  assert.match(route, /TextEncoder\(\)\.encode\(raw\)\.length > MAX_BODY_BYTES/);
  assert.ok(route.indexOf("TextEncoder().encode(raw)") < route.indexOf("JSON.parse(raw)"));
});

test("website embed only displays success after a successful HTTP response", () => {
  assert.match(settings, /ok = res\.ok/);
  assert.match(settings, /if \(ok\) \{ e\.target\.innerHTML/);
  assert.match(settings, /data-kydos-error/);
});

test("email matching escapes SQL LIKE wildcards", () => {
  assert.match(route, /f\.email\.replace\(/);
  assert.match(route, /q\.ilike\("email"/);
});

test("existing-contact custom-field updates remain workspace scoped", () => {
  assert.match(route, /\.from\("contacts"\)\.update\(\{ custom:.*?\.eq\("workspace_id", ws\.id\)\.eq\("id", contactId\)/s);
});


test("duplicate contact custom-field read is scoped to the same workspace", () => {
  assert.match(route, /\.from\("contacts"\)\.select\("custom"\)\.eq\("workspace_id", ws\.id\)\.eq\("id", contactId\)\.single\(\)/);
});

test("unknown, inactive or unverified hosted forms fail closed before contact writes or triggers", () => {
  const formLookup = route.indexOf('.from("hosted_forms")');
  const firstContactLookup = route.indexOf('.from("contacts")');
  const formCheck = route.indexOf('if (!hf) return Response.json({ error: "Form not found or inactive" }');
  const errorCheck = route.indexOf('if (formError) return Response.json({ error: "Form unavailable" }');
  assert.ok(formLookup >= 0 && firstContactLookup > formLookup, "form must be checked before contact access");
  assert.ok(formCheck > formLookup && formCheck < firstContactLookup, "inactive forms must stop before saving any contact");
  assert.ok(errorCheck > formLookup && errorCheck < firstContactLookup, "form lookup error must fail closed");
  assert.match(route.slice(formLookup, firstContactLookup), /\.eq\("active", true\)/);
  assert.ok(route.indexOf('fireTrigger(') > formCheck, "no automation trigger may precede the form check");
});
