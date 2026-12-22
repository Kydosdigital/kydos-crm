import { supabaseAdmin } from "@/lib/supabase/admin";
import { paymentIntentCard, verifyStripe } from "@/lib/stripe";
import { recordPayment } from "@/lib/accounting";
import { invoiceSubscriptionId } from "@/lib/billing";
import { fireTrigger } from "@/lib/automation";
import { notifyOwner } from "@/lib/notify";
import { sendMetaEvent } from "@/lib/capi";
import { logActivity } from "@/lib/log";

// Stripe > Developers > Webhooks > <app>/api/webhooks/stripe, events checkout.session.completed, checkout.session.async_payment_succeeded, invoice.paid, invoice.payment_failed, customer.subscription.deleted, charge.refunded, payment_intent.succeeded. Secret = STRIPE_WEBHOOK_SECRET.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyStripe(raw, req.headers.get("stripe-signature"))) return new Response("Invalid signature", { status: 403 });
  const ev = JSON.parse(raw);
  const db = supabaseAdmin();
  const o = ev.data?.object ?? {};
  // Retainers (monthly card subscriptions)
  if (ev.type === "checkout.session.completed" && String(o.client_reference_id ?? "").startsWith("ret:")) {
    const rid = String(o.client_reference_id).slice(4);
    const { data: existing } = await db.from("retainers").select("workspace_id,stripe_subscription_id,description").eq("id", rid).maybeSingle();
    if (existing?.stripe_subscription_id) {
      // A redelivery repeats the same id. A different one means the client completed two checkouts.
      if (existing.stripe_subscription_id !== o.subscription) await notifyOwner(existing.workspace_id, "Possible duplicate subscription", `${existing.description}: a second subscription (${o.subscription}) was started. Cancel it in Stripe.`);
      return new Response("ok");
    }
    const { data: r } = await db.from("retainers").update({ status: "active", stripe_customer_id: o.customer, stripe_subscription_id: o.subscription, started_at: new Date().toISOString() }).eq("id", rid).select("*").maybeSingle();
    if (r) {
      await tagContact(db, r.workspace_id, r.contact_id, "retainer-client");
      await fireTrigger(r.workspace_id, r.contact_id, { type: "tag_added", tag: "retainer-client" });
      await sendMetaEvent(r.workspace_id, r.contact_id, "Purchase", Number(r.amount_gbp));
      await notifyOwner(r.workspace_id, "New retainer started", `£${r.amount_gbp}/month: ${r.description}`);
      await logActivity(r.workspace_id, "stripe", "retainer started", "retainer", r.id, `£${r.amount_gbp}/month`);
    }
    return new Response("ok");
  }
  if (ev.type === "invoice.paid" || ev.type === "invoice.payment_failed" || ev.type === "customer.subscription.deleted") {
    const subId = (ev.type === "customer.subscription.deleted" ? o.id : invoiceSubscriptionId(o)) as string | undefined;
    if (!subId) return new Response("ok");
    const { data: r } = await db.from("retainers").select("*").eq("stripe_subscription_id", subId).maybeSingle();
    if (!r) return new Response("ok");
    if (ev.type === "invoice.paid") {
      // The ledger key makes a redelivered event a no-op, so a payment is counted once.
      const { error: ledger } = await db.from("payments").insert({ workspace_id: r.workspace_id, contact_id: r.contact_id, retainer_id: r.id, amount: Number(o.amount_paid) / 100 || Number(r.amount_gbp), method: "card", reference: r.description, stripe_key: o.id });
      if (ledger) return ledger.code === "23505" ? new Response("ok") : new Response("Try again", { status: 500 });
      await db.from("retainers").update({ status: "active", last_paid_at: new Date().toISOString(), paid_count: (r.paid_count ?? 0) + 1 }).eq("id", r.id);
      await db.from("notes").insert({ workspace_id: r.workspace_id, contact_id: r.contact_id, body: `Retainer payment received: £${r.amount_gbp}` });
      await logActivity(r.workspace_id, "stripe", "retainer paid", "retainer", r.id, `£${r.amount_gbp}`);
      await fireTrigger(r.workspace_id, r.contact_id, { type: "invoice_paid" });
    } else if (ev.type === "invoice.payment_failed") {
      await db.from("retainers").update({ status: "past_due" }).eq("id", r.id);
      await tagContact(db, r.workspace_id, r.contact_id, "payment-failed");
      await fireTrigger(r.workspace_id, r.contact_id, { type: "tag_added", tag: "payment-failed" });
      await notifyOwner(r.workspace_id, "Retainer payment failed", `£${r.amount_gbp}/month: ${r.description}. Stripe will retry automatically.`);
    } else {
      await db.from("retainers").update({ status: "cancelled" }).eq("id", r.id);
      await logActivity(r.workspace_id, "stripe", "retainer cancelled", "retainer", r.id);
    }
    return new Response("ok");
  }
  // Automatic charges to a saved card. A safety net if the scheduler did not hear Stripe's answer; the key stops double counting.
  if (ev.type === "payment_intent.succeeded") {
    const invoiceId = o.metadata?.invoice_id as string | undefined;
    if (!invoiceId || !/^[0-9a-f-]{36}$/i.test(invoiceId) || o.currency !== "gbp") return new Response("ok");
    const res = await recordPayment(db, invoiceId, { amount: Number(o.amount_received) / 100, method: "card", reference: "Saved card", stripeKey: o.id, paymentIntent: o.id });
    return res.error && res.error !== "Invoice not found" ? new Response("Try again", { status: 500 }) : new Response("ok");
  }
  if (ev.type === "charge.refunded") {
    const intent = o.payment_intent as string | undefined;
    if (!intent) return new Response("ok");
    const { data: rows, error } = await db.from("payments").select("invoice_id,amount").eq("stripe_payment_intent", intent);
    if (error) return new Response("Try again", { status: 500 });
    const invoiceId = rows?.find((r) => r.invoice_id)?.invoice_id as string | undefined;
    if (!invoiceId) return new Response("ok");
    // Stripe reports the running total refunded on the charge; record only what is new.
    const already = -(rows ?? []).filter((r) => Number(r.amount) < 0).reduce((a, r) => a + Math.round(Number(r.amount) * 100), 0);
    const extra = Number(o.amount_refunded) - already;
    if (extra <= 0) return new Response("ok");
    const res = await recordPayment(db, invoiceId, { amount: -extra / 100, method: "card", reference: "Stripe refund", stripeKey: `refund:${o.id}:${o.amount_refunded}`, paymentIntent: intent });
    return res.error ? new Response("Try again", { status: 500 }) : new Response("ok");
  }
  // Delayed methods (such as Bacs) complete the session first and confirm the money later.
  if (ev.type !== "checkout.session.completed" && ev.type !== "checkout.session.async_payment_succeeded") return new Response("ok");
  const id = o.client_reference_id as string | undefined;
  if (!id || !/^[0-9a-f-]{36}$/i.test(id) || o.payment_status !== "paid") return new Response("ok");
  const { data: found, error: findError } = await db.from("invoices").select("id,workspace_id,number,recurring_id").eq("id", id).maybeSingle();
  if (findError) return new Response("Try again", { status: 500 });
  if (!found) return new Response("ok");
  if (o.currency !== "gbp" || !(Number(o.amount_total) > 0)) {
    await notifyOwner(found.workspace_id, `Check payment for ${found.number}`, `Stripe reported a payment that is not in pounds, so it was not recorded. Session ${o.id}.`);
    return new Response("ok");
  }
  const intent = typeof o.payment_intent === "string" ? o.payment_intent : null;
  const res = await recordPayment(db, found.id, { amount: Number(o.amount_total) / 100, method: "card", stripeKey: o.id, paymentIntent: intent });
  if (res.error) return new Response("Try again", { status: 500 });
  if (found.recurring_id && intent) {
    const card = await paymentIntentCard(intent);
    if (card) await db.from("recurring_invoices").update({ stripe_customer_id: card.customer, stripe_payment_method_id: card.paymentMethod }).eq("id", found.recurring_id).eq("auto_charge", true).is("stripe_payment_method_id", null);
  }
  return new Response("ok");
}

async function tagContact(db: ReturnType<typeof supabaseAdmin>, ws: string, contactId: string, tag: string) {
  const { data: c } = await db.from("contacts").select("tags").eq("id", contactId).eq("workspace_id", ws).single();
  if (c && !(c.tags ?? []).includes(tag)) await db.from("contacts").update({ tags: [...(c.tags ?? []), tag] }).eq("id", contactId);
}
