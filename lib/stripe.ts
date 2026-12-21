import { createHmac, timingSafeEqual } from "crypto";

/** Creates a Stripe Checkout payment link for an invoice. Needs STRIPE_SECRET_KEY; returns null until it is set. */
export async function createPayLink(inv: { id: string; number: string; description: string; amount_gbp: number; email?: string | null }) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const p = new URLSearchParams({
    mode: "payment",
    "line_items[0][price_data][currency]": "gbp",
    "line_items[0][price_data][product_data][name]": `${inv.number}: ${inv.description}`.slice(0, 120),
    "line_items[0][price_data][unit_amount]": String(Math.round(Number(inv.amount_gbp) * 100)),
    "line_items[0][quantity]": "1",
    client_reference_id: inv.id,
    success_url: `${process.env.NEXT_PUBLIC_APP_URL}/f/paid`,
    cancel_url: `${process.env.NEXT_PUBLIC_APP_URL}/f/paid?cancelled=1`,
  });
  if (inv.email) p.set("customer_email", inv.email);
  const r = await fetch("https://api.stripe.com/v1/checkout/sessions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" }, body: p });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message ?? `Stripe ${r.status}`);
  return { url: j.url as string, sessionId: j.id as string };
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
  return { url: j.url as string };
}

export async function cancelStripeSubscription(subId: string) {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return false;
  const r = await fetch(`https://api.stripe.com/v1/subscriptions/${subId}`, { method: "DELETE", headers: { Authorization: `Bearer ${key}` } });
  return r.ok;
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
