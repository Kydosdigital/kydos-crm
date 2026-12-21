import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";

const SECRET = "whsec_test_secret";
process.env.STRIPE_WEBHOOK_SECRET = SECRET;
const { verifyStripe } = await import("../lib/stripe.ts");

const body = JSON.stringify({ id: "evt_1", type: "checkout.session.completed" });
const now = () => Math.floor(Date.now() / 1000);
const sign = (t, secret = SECRET, raw = body) => createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");

test("a single valid v1 signature is accepted", () => {
  const t = now();
  assert.equal(verifyStripe(body, `t=${t},v1=${sign(t)}`), true);
});

test("during a secret roll any matching v1 is accepted, whichever position it is in", () => {
  const t = now();
  assert.equal(verifyStripe(body, `t=${t},v1=${sign(t, "whsec_old")},v1=${sign(t)}`), true);
  assert.equal(verifyStripe(body, `t=${t},v1=${sign(t)},v1=${sign(t, "whsec_old")}`), true);
  assert.equal(verifyStripe(body, `t=${t},v0=deadbeef,v1=${sign(t)}`), true);
});

test("no matching v1 is rejected", () => {
  const t = now();
  assert.equal(verifyStripe(body, `t=${t},v1=${sign(t, "whsec_a")},v1=${sign(t, "whsec_b")}`), false);
  assert.equal(verifyStripe(body, `t=${t},v0=${sign(t)}`), false);
  assert.equal(verifyStripe(body + " ", `t=${t},v1=${sign(t)}`), false);
});

test("timestamps must be numeric and within five minutes", () => {
  const t = now();
  assert.equal(verifyStripe(body, `t=${t - 301},v1=${sign(t - 301)}`), false);
  assert.equal(verifyStripe(body, `t=abc,v1=${sign("abc")}`), false);
  assert.equal(verifyStripe(body, `v1=${sign(t)}`), false);
});

test("missing secret or header is rejected", () => {
  assert.equal(verifyStripe(body, null), false);
  assert.equal(verifyStripe(body, ""), false);
  delete process.env.STRIPE_WEBHOOK_SECRET;
  const t = now();
  assert.equal(verifyStripe(body, `t=${t},v1=${sign(t)}`), false);
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
});

for (const route of ["twilio", "twilio-voice"]) {
  test(`${route} webhook refuses with 403 before validating when TWILIO_AUTH_TOKEN is unset`, () => {
    const src = readFileSync(new URL(`../app/api/webhooks/${route}/route.ts`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /TWILIO_AUTH_TOKEN!/);
    const guard = src.indexOf('if (!token) return new Response("Invalid signature", { status: 403 });');
    const validate = src.indexOf("twilio.validateRequest(token,");
    assert.ok(guard > 0 && validate > guard, "token guard must come before validateRequest");
  });
}
