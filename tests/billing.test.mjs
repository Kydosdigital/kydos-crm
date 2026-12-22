// Run: node --test tests/billing.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { invoiceSubscriptionId, nextNumber, payLink, payToken, verifyPayToken } from "../lib/billing.ts";
import { verifyStripe } from "../lib/stripe.ts";

process.env.CRON_SECRET = "test-cron";
process.env.STRIPE_WEBHOOK_SECRET = "test-whsec";

test("pay tokens are bound to the record and its kind", () => {
  const t = payToken("invoice", "abc");
  assert.ok(verifyPayToken("invoice", "abc", t));
  assert.ok(!verifyPayToken("invoice", "abd", t));
  assert.ok(!verifyPayToken("retainer", "abc", t));
  assert.ok(!verifyPayToken("invoice", "abc", ""));
  assert.match(payLink("invoice", "abc"), /\/f\/pay\/invoice\/abc\?t=[0-9a-f]{32}$/);
});

test("subscription id is read from both Stripe invoice shapes", () => {
  assert.equal(invoiceSubscriptionId({ parent: { subscription_details: { subscription: "sub_new" } } }), "sub_new");
  assert.equal(invoiceSubscriptionId({ subscription: "sub_old", parent: null }), "sub_old");
  assert.equal(invoiceSubscriptionId({ parent: null }), undefined);
});

test("numbers follow the highest one issued with the prefix", () => {
  assert.equal(nextNumber("INV-", []), "INV-0001");
  assert.equal(nextNumber("INV-", ["INV-0007", "INV-0002"]), "INV-0008");
  assert.equal(nextNumber("EST-", ["EST-0009"], 1), "EST-0011");
});

test("webhook signature accepts any current secret's signature and rejects others", () => {
  const t = Math.floor(Date.now() / 1000);
  const good = createHmac("sha256", "test-whsec").update(`${t}.{}`).digest("hex");
  assert.ok(verifyStripe("{}", `t=${t},v1=${"0".repeat(64)},v1=${good}`));
  assert.ok(verifyStripe("{}", `t=${t},v1=${good},v1=${"0".repeat(64)}`));
  assert.ok(!verifyStripe("{}", `t=${t},v1=${"0".repeat(64)}`));
  assert.ok(!verifyStripe("{}", `t=${t - 1000},v1=${good}`));
});
