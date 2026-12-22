// Unit tests for dependency-free library modules. Run: node --test tests/unit-pure-libs.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { parseSteps, stepsToText, triggerConfig, triggerValue } from "../lib/automationSteps.ts";
import { PRESETS } from "../lib/automationPresets.ts";
import { bodyToHtml, brandEmail, brandText } from "../lib/emailBrand.ts";
import { isSelfSignupEnabled } from "../lib/signup-gate.ts";

process.env.CRON_SECRET = "unit-test-secret";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_unit";
const { trackHtml, verifyClick, verifyOpen, linkify } = await import("../lib/tracking.ts");
const { verifyStripe } = await import("../lib/stripe.ts");

// ── Automation step text ──────────────────────────────────────────────
test("every ready-made automation preset parses into known step types", () => {
  const KNOWN = new Set(["send_email", "notify", "send_sms", "wait", "add_tag", "remove_tag", "create_task", "create_opportunity", "wait_weekday", "enrol", "move_stage", "skip_if", "skip_unless", "wait_until", "wait_before", "wait_after", "webhook", "assign_owner", "set_field", "split", "send_whatsapp", "stop_if_replied", "end"]);
  for (const p of PRESETS) {
    const steps = parseSteps(p.steps);
    assert.ok(steps.length > 0, `${p.key} has no steps`);
    for (const s of steps) assert.ok(KNOWN.has(s.type), `${p.key} uses unknown step "${s.type}"`);
  }
});

test("presets survive the editor round trip unchanged", () => {
  for (const p of PRESETS) {
    const once = parseSteps(p.steps);
    assert.deepEqual(parseSteps(stepsToText(once)), once, p.key);
  }
});

test("message bodies keep their line breaks and pipes through the editor", () => {
  const steps = [
    { type: "send_email", config: { subject: "Hello", body: "Line one\nLine two | with a pipe" } },
    { type: "send_sms", config: { body: "Hi\nthere" } },
    { type: "send_whatsapp", config: { template: "welcome", vars: ["Ann", "two\nlines"] } },
  ];
  const text = stepsToText(steps);
  assert.equal(text.split("\n").length, 3, "each step must stay on one line");
  assert.deepEqual(parseSteps(text), steps);
});

test("step arguments are parsed into typed config", () => {
  assert.deepEqual(parseSteps("wait: 48")[0], { type: "wait", config: { hours: 48 } });
  assert.deepEqual(parseSteps("create_opportunity: Website | 1500 | Proposal")[0].config, { title: "Website", value: 1500, stage: "Proposal" });
  assert.deepEqual(parseSteps("set_field: plan = gold=premium")[0].config, { key: "plan", value: "gold=premium" });
  assert.deepEqual(parseSteps("split: 30 | 2")[0].config, { pct: 30, n: 2 });
  assert.deepEqual(parseSteps("stop_if_replied")[0], { type: "stop_if_replied", config: {} });
  assert.deepEqual(parseSteps("  \n\n  "), []);
});

test("documented quirk: a zero or invalid wait falls back to 24 hours", () => {
  // Recorded in docs/ENGINEERING_CHECKLIST.md. Changing it alters live automations, so it is pinned here, not fixed silently.
  assert.equal(parseSteps("wait: 0")[0].config.hours, 24);
  assert.equal(parseSteps("wait: soon")[0].config.hours, 24);
});

test("trigger config and editor value round trip", () => {
  assert.deepEqual(triggerConfig("tag_added", "vip"), { tag: "vip" });
  assert.equal(triggerValue("tag_added", { tag: "vip" }), "vip");
  assert.deepEqual(triggerConfig("date_reached", "birthday, -3, yearly"), { field: "birthday", offset_days: "-3", yearly: "1" });
  assert.equal(triggerValue("date_reached", { field: "birthday", offset_days: "-3", yearly: "1" }), "birthday, -3, yearly");
  assert.deepEqual(triggerConfig("contact_created", "ignored"), {});
});

// ── Email branding ────────────────────────────────────────────────────
test("email body escapes HTML from merge fields and form input", () => {
  const html = bodyToHtml('<script>alert(1)</script> "quoted" & <b>bold</b>', "#000000");
  assert.ok(!html.includes("<script>"));
  assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes("&quot;quoted&quot; &amp;"));
});

test("buttons only accept http(s) links", () => {
  assert.match(bodyToHtml("[button: Pay now | https://pay.example.com/x]", "#000000"), /href="https:\/\/pay\.example\.com\/x"/);
  const bad = bodyToHtml("[button: Click | javascript:alert(1)]", "#000000");
  assert.ok(!bad.includes('href="javascript'), "javascript: URLs must never become links");
});

test("branded email carries the business address and unsubscribe link (PECR footer)", () => {
  const html = brandEmail({ name: "Acme <Ltd>", business_address: "1 High St", brand_color: "not-a-colour" }, "Hi", { unsubscribeUrl: "https://app.example/u/1?t=x" });
  assert.ok(html.includes("Acme &lt;Ltd&gt;, 1 High St"));
  assert.ok(html.includes('href="https://app.example/u/1?t=x"'));
  assert.ok(html.includes("#8f0000"), "invalid brand colours fall back to the default");
  const text = brandText({ name: "Acme", business_address: "1 High St" }, "[button: Book | https://cal.example/x]", "https://app.example/u/1");
  assert.ok(text.includes("Book: https://cal.example/x"));
  assert.ok(text.includes("Unsubscribe: https://app.example/u/1"));
});

// ── Link and open tracking signatures ─────────────────────────────────
test("tracked links are signed and tampering is rejected", () => {
  const html = trackHtml('<a href="https://site.example/a">x</a> <a href="https://app.example/u/123?t=1">unsub</a>', "msg-1");
  const m = html.match(/m=msg-1&u=([^&]+)&s=([0-9a-f]+)/);
  assert.ok(m, "link must be rewritten to the tracker");
  const url = decodeURIComponent(m[1]);
  assert.equal(url, "https://site.example/a");
  assert.ok(verifyClick("msg-1", url, m[2]));
  assert.ok(!verifyClick("msg-1", "https://evil.example/", m[2]), "a different destination must fail (no open redirect)");
  assert.ok(!verifyClick("msg-2", url, m[2]));
  assert.ok(html.includes('href="https://app.example/u/123?t=1"'), "unsubscribe links are never wrapped");
  const open = html.match(/api\/t\/o\?m=msg-1&s=([0-9a-f]+)/);
  assert.ok(open && verifyOpen("msg-1", open[1]));
  assert.ok(!verifyOpen("msg-1", "0".repeat(24)));
  assert.equal(linkify("see https://x.example/a."), 'see <a href="https://x.example/a.">https://x.example/a.</a>');
});

// ── Stripe webhook signature ──────────────────────────────────────────
const stripeHeader = (raw, t = Math.floor(Date.now() / 1000), secret = "whsec_unit") =>
  `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;

test("Stripe signatures are verified with a five minute replay window", () => {
  const raw = JSON.stringify({ id: "evt_1" });
  assert.ok(verifyStripe(raw, stripeHeader(raw)));
  assert.ok(!verifyStripe(raw + " ", stripeHeader(raw)), "body tampering");
  assert.ok(!verifyStripe(raw, stripeHeader(raw, Math.floor(Date.now() / 1000) - 301)), "replayed after five minutes");
  assert.ok(!verifyStripe(raw, stripeHeader(raw, undefined, "whsec_other")), "wrong secret");
  assert.ok(!verifyStripe(raw, null));
  assert.ok(!verifyStripe(raw, "garbage"));
});

// ── Feature gates ─────────────────────────────────────────────────────
test("self sign-up is off unless the flag is exactly 'true'", () => {
  const before = process.env.KYDOS_SELF_SIGNUP_ENABLED;
  for (const v of [undefined, "", "1", "TRUE", "yes", " true"]) {
    if (v === undefined) delete process.env.KYDOS_SELF_SIGNUP_ENABLED; else process.env.KYDOS_SELF_SIGNUP_ENABLED = v;
    assert.equal(isSelfSignupEnabled(), false, `value ${JSON.stringify(v)}`);
  }
  process.env.KYDOS_SELF_SIGNUP_ENABLED = "true";
  assert.equal(isSelfSignupEnabled(), true);
  if (before === undefined) delete process.env.KYDOS_SELF_SIGNUP_ENABLED; else process.env.KYDOS_SELF_SIGNUP_ENABLED = before;
});
