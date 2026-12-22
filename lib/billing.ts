import { createHmac, timingSafeEqual } from "crypto";

// Emailed payment links point at the CRM, not at Stripe: a Checkout Session dies after 24 hours,
// so one is created (or reused) at the moment the client clicks.
export type PayKind = "invoice" | "retainer";

export function payToken(kind: PayKind, id: string) {
  const secret = process.env.CRON_SECRET;
  if (!secret) throw new Error("CRON_SECRET is not set");
  return createHmac("sha256", secret).update(`pay:${kind}:${id}`).digest("hex").slice(0, 32);
}

export function verifyPayToken(kind: PayKind, id: string, token: string) {
  if (!process.env.CRON_SECRET) return false;
  const a = Buffer.from(payToken(kind, id)), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function payLink(kind: PayKind, id: string) {
  const base = process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
  return `${base}/f/pay/${kind}/${id}?t=${payToken(kind, id)}`;
}

/** Subscription id on a Stripe invoice. API 2025-03-31 moved it under `parent`; older versions use `subscription`. */
export function invoiceSubscriptionId(o: { subscription?: unknown; parent?: { subscription_details?: { subscription?: unknown } | null } | null }) {
  const v = o.parent?.subscription_details?.subscription ?? o.subscription;
  if (typeof v === "string") return v;
  return (v as { id?: string } | null | undefined)?.id;
}

/** Next document number, taken from the last one issued so that deleted rows never cause a repeat. */
export function nextNumber(kind: "invoice" | "estimate", last: string | null | undefined, offset = 0) {
  const n = Number(last?.match(/(\d+)$/)?.[1] ?? 0) + 1 + offset;
  return `${kind === "estimate" ? "EST" : "INV"}-${String(n).padStart(4, "0")}`;
}
