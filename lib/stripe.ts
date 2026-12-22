import { createHmac, timingSafeEqual } from "crypto";

/**
 * Creates a Stripe Checkout payment page for the amount now due on an invoice. Needs STRIPE_SECRET_KEY; returns null until it is set.
 * With saveCard, the client is told the card will be kept and charged for later invoices in the same series.
 */
export async function createPayLink(inv: { id: string; number: string; description: string; amount_gbp: number; email?: string | null; saveCard?: boolean; returnUrl?: string }) {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  const app = process.env.NEXT_PUBLIC_APP_URL;
  const p = new URLSearchParams({
    mode: "payment",
    "line_items[0][price_data][currency]": "gbp",
    "line_items[0][price_data][product_data][name]": `${inv.number}: ${inv.description}`.slice(0, 120),
    "line_items[0][price_data][unit_amount]": String(Math.round(Number(inv.amount_gbp) * 100)),
    "line_items[0][quantity]": "1",
    client_reference_id: inv.id,
    success_url: `${app}/f/paid`,
    cancel_url: inv.returnUrl ?? `${app}/f/paid?cancelled=1`,
  });
  if (inv.email) p.set("customer_email", inv.email);
  if (inv.saveCard) {
    p.set("customer_creation", "always");
    p.set("payment_intent_data[setup_future_usage]", "off_session");
    p.set("custom_text[submit][message]", "Your card will be saved and charged automatically for future invoices in this series. Reply to our email to stop this.");
  }
  const j = await stripePost("checkout/sessions", p);
  return { url: j.url as string, sessionId: j.id as string };
}

async function stripePost(path: string, body: URLSearchParams, idempotencyKey?: string) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, "Content-Type": "application/x-www-form-urlencoded", ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}) },
    body,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? `Stripe ${r.status}`);
  return j;
}

/** Charges a card the client saved earlier. The idempotency key stops a repeated run charging twice. */
export async function chargeSavedCard(c: { invoiceId: string; description: string; amount_gbp: number; customerId: string; paymentMethodId: string }) {
  if (!process.env.STRIPE_SECRET_KEY) return null;
  const j = await stripePost("payment_intents", new URLSearchParams({
    amount: String(Math.round(Number(c.amount_gbp) * 100)),
    currency: "gbp",
    customer: c.customerId,
    payment_method: c.paymentMethodId,
    off_session: "true",
    confirm: "true",
    description: c.description.slice(0, 200),
    "metadata[invoice_id]": c.invoiceId,
  }), `auto:${c.invoiceId}`);
  return { id: j.id as string, status: j.status as string };
}

/** The customer and saved card behind a completed payment. */
export async function paymentIntentCard(id: string) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const r = await fetch(`https://api.stripe.com/v1/payment_intents/${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${key}` } });
  const j = await r.json();
  if (!r.ok || typeof j.customer !== "string" || typeof j.payment_method !== "string") return null;
  return { customer: j.customer as string, paymentMethod: j.payment_method as string };
}

/** An existing Checkout Session if it can still be paid, so that two clicks do not open two payable sessions. */
export async function openSessionUrl(sessionId: string) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const r = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, { headers: { Authorization: `Bearer ${key}` } });
  const j = await r.json();
  return r.ok && j.status === "open" ? (j.url as string) : null;
}

/** Closes an open Checkout Session so a voided or manually settled invoice cannot be paid by card. */
export async function expireSession(sessionId: string) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return;
  // Stripe rejects sessions that are already complete or expired; there is nothing to close then.
  await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`, { method: "POST", headers: { Authorization: `Bearer ${key}` } });
}

/** Creates a Stripe Checkout link for a monthly card subscription (retainer). The client enters their card once; Stripe then bills monthly. */
export async function createRetainerLink(r: { id: string; description: string; amount_gbp: number; email?: string | null }) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const p = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price_data][currency]": "gbp",
    "line_items[0][price_data][product_data][name]": r.description.slice(0, 120),
    "line_items[0][price_data][unit_amount]": String(Math.round(Number(r.amount_gbp) * 100)),
    "line_items[0][price_data][recurring][interval]": "month",
    "line_items[0][quantity]": "1",
    client_reference_id: `ret:${r.id}`,
    "subscription_data[metadata][retainer_id]": r.id,
    success_url: `${process.env.NEXT_PUBLIC_APP_URL}/f/paid`,
    cancel_url: `${process.env.NEXT_PUBLIC_APP_URL}/f/paid?cancelled=1`,
  });
  if (r.email) p.set("customer_email", r.email);
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" }, body: p });
  const j = await res.json();
  if (!res.ok) throw new Error(j?.error?.message ?? `Stripe ${res.status}`);
  return { url: j.url as string, sessionId: j.id as string };
}

export async function cancelStripeSubscription(subId: string) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return false;
  const r = await fetch(`https://api.stripe.com/v1/subscriptions/${subId}`, { method: "DELETE", headers: { Authorization: `Bearer ${key}` } });
  return r.ok || r.status === 404; // 404: already gone in Stripe
}

/**
 * Verifies a Stripe-Signature header (t=...,v1=...[,v1=...]) against STRIPE_WEBHOOK_SECRET, with a 5 minute tolerance.
 * Stripe sends one v1 signature per active signing secret, so during a secret roll the header carries two;
 * any one matching is enough, as Stripe's own libraries do.
 */
export function verifyStripe(raw: string, header: string | null) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret || !header) return false;
  let t = "";
  const signatures: string[] = [];
  for (const item of header.split(",")) {
    const i = item.indexOf("=");
    if (i < 1) continue;
    const key = item.slice(0, i).trim(), value = item.slice(i + 1).trim();
    if (key === "t") t = value;
    else if (key === "v1" && value) signatures.push(value);
  }
  const ts = Number(t);
  if (!t || !Number.isFinite(ts) || !signatures.length || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const b = Buffer.from(createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex"));
  return signatures.some((sig) => {
    const a = Buffer.from(sig);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}
