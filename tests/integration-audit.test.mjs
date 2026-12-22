// Integration audit fixes: TwiML escaping, call number checks and honest integration status.
// Run: node --test tests/integration-audit.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { escapeXml, isE164 } from "../lib/twiml.ts";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("escapeXml makes any text safe inside TwiML", () => {
  assert.equal(escapeXml("Smith & Co"), "Smith &amp; Co");
  assert.equal(escapeXml(`<Dial>"x"'y'</Dial>`), "&lt;Dial&gt;&quot;x&quot;&apos;y&apos;&lt;/Dial&gt;");
  assert.equal(escapeXml(null), "");
  assert.equal(escapeXml("+447700900123"), "+447700900123", "valid numbers are unchanged");
  // No bare ampersand survives: every & starts an entity.
  assert.doesNotMatch(escapeXml("A & B && C"), /&(?!amp;|lt;|gt;|quot;|apos;)/);
});

test("isE164 accepts international numbers only", () => {
  for (const ok of ["+447700900123", "+12025550123", "+3531234567"]) assert.equal(isE164(ok), true, ok);
  for (const bad of ["07700900123", "+44 7700 900123", "+0447700900123", "+44</Number><Number>+1900", "", null, "+123"]) assert.equal(isE164(bad), false, String(bad));
});

test("the inbound call webhook escapes everything it puts into TwiML", () => {
  const route = read("app/api/webhooks/twilio-voice/route.ts");
  assert.match(route, /Thanks for calling \$\{escapeXml\(ws\.name\)\}/);
  assert.match(route, /callerId="\$\{escapeXml\(callNumber\)\}"/);
  assert.match(route, /<Number>\$\{escapeXml\(ws\.call_forward_number\)\}<\/Number>/);
  assert.doesNotMatch(route, /\$\{ws\.name\}|\$\{ws\.call_forward_number\}|callerId="\$\{callNumber\}"/, "no raw values in TwiML");
});

test("click-to-call checks the number and the Twilio keys before dialling, and escapes the TwiML", () => {
  const calls = read("lib/calls.ts");
  const guard = calls.indexOf("isE164(contact.phone)");
  const keys = calls.indexOf("!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN");
  const client = calls.indexOf("twilio(process.env.TWILIO_ACCOUNT_SID");
  assert.ok(guard > 0 && keys > 0 && client > guard && client > keys, "checks run before the Twilio client is created");
  assert.match(calls, /callerId="\$\{escapeXml\(ws\.call_number\)\}"/);
  assert.match(calls, /<Number>\$\{escapeXml\(contact\.phone\)\}<\/Number>/);
});

test("the Integrations page checks every key an integration needs", () => {
  const src = read("lib/integrations.ts");
  const outlook = src.match(/\{ key: "outlook"[^\n]*/)?.[0] ?? "";
  for (const env of ["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "MICROSOFT_TENANT_ID", "CRON_SECRET"]) {
    assert.ok(outlook.includes(`"${env}"`), `Outlook must require ${env}`);
  }
  assert.match(src, /key: "inbound"[^\n]*envs: \["INBOUND_API_KEY"\]/);
  assert.match(src, /key: "cron"[^\n]*envs: \["CRON_SECRET"\]/);
});
