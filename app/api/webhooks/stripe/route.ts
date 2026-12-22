import { randomUUID } from "crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { paymentIntentCard, verifyStripe } from "@/lib/stripe";
import { recordPayment } from "@/lib/accounting";
import { invoiceSubscriptionId } from "@/lib/billing";
import { fireTrigger } from "@/lib/automation";
import { notifyOwner } from "@/lib/notify";
import { sendMetaEvent } from "@/lib/capi";
import { logActivity } from "@/lib/log";

// A 'processing' claim older than this is treated as abandoned (the earlier attempt was killed) and may be taken over (KD-163).
const STALE_CLAIM_MS = 10 * 60 * 1000;

// Stripe > Developers > Webhooks > <app>/api/webhooks/stripe, events checkout.session.completed, checkout.session.async_payment_succeeded, invoice.paid, invoice.payment_failed, customer.subscription.deleted, charge.refunded, payment_intent.succeeded. Secret = STRIPE_WEBHOOK_SECRET.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyStripe(raw, req.headers.get("stripe-signature"))) return new Response("Invalid signature", { status: 403 });
  const ev = JSON.parse(raw);
  const db = supabaseAdmin();
  // Stripe redelivers events. Claim the event id as 'processing' with a fresh token; only the holder of that token may finalise
  // or release the claim, so a slow worker cannot touch a takeover's claim (KD-163).
  const eventId = String(ev.id);
  const token = randomUUID();
  const { error: claimErr } = await db.from("stripe_events").insert({ event_id: eventId, type: String(ev.type), status: "processing", claim_token: token });
  if (claimErr) {
    if (claimErr.code !== "23505") return new Response("Could not record event", { status: 500 });
    const { data: prior } = await db.from("stripe_events").select("status").eq("event_id", eventId).maybeSingle();
    // Already finished: acknowledge the repeat.
    if (prior?.status === "processed") return new Response("ok");
    // Still processing: take over only a stale claim, atomically, with a new token. Otherwise ask Stripe to retry later.
    const staleBefore = new Date(Date.now() - STALE_CLAIM_MS).toISOString();
    const { data: reclaimed } = await db
      .from("stripe_events")
      .update({ claim_token: token, received_at: new Date().toISOString() })
      .eq("event_id", eventId)
      .eq("status", "processing")
      .lt("received_at", staleBefore)
      .select("event_id");
    if (!reclaimed || reclaimed.length === 0) return new Response("Event still processing", { status: 500 });
  }
  try {
    const res = await handleEvent(db, ev, eventId);
    // Finalise only if this worker still owns the claim. If a takeover replaced it, ask Stripe to retry rather than mark its claim (KD-163).
    const { data: done, error: doneErr } = await db
      .from("stripe_events")
      .update({ status: "processed" })
      .eq("event_id", eventId)
      .eq("claim_token", token)
      .select("event_id");
    if (doneErr) throw doneErr;
    if (!done || done.length === 0) return new Response("Claim taken over; retry", { status: 500 });
    return res;
  } catch (err) {
    // Release only our own claim, so Stripe's retry runs the event again instead of being acknowledged as a duplicate (KD-163).
    await db.from("stripe_events").delete().eq("event_id", eventId).eq("claim_token", token);
    throw err;
  }
}

// The Stripe payload is untyped JSON, as in the original handler.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function handleEvent(db: ReturnType<typeof supabaseAdmin>, ev: any, eventId: string): Promise<Response> {
  const o = ev.data?.object ?? {};
  // Retainers (monthly card subscriptions). Unchanged behaviour: any failure retries the event.
  if (ev.type === "checkout.session.completed" && String(o.client_reference_id ?? "").startsWith("ret:")) {
    const rid = String(o.client_reference_id).slice(4);
    const { data: existing } = await db.from("retainers").select("workspace_id,stripe_subscription_id,description").eq("id", rid).maybeSingle();
    if (existing?.stripe_subscription_id) {
      // A redelivery repeats the same id. A different one means the client completed two checkouts.
      if (existing.stripe_subscription_id !== o.subscription) await notifyOwner(existing.workspace_id, "Possible duplicate subscription", `${existing.description}: a second subscription (${o.subscription}) was started. Cancel it in Stripe.`);
      return new Response("ok");
    }
    const { data: r, error } = await db.from("retainers").update({ status: "active", stripe_customer_id: o.customer, stripe_subscription_id: o.subscription, started_at: new Date().toISOString() }).eq("id", rid).select("*").maybeSingle();
    if (error) throw error;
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
    const { data: r, error: findErr } = await db.from("retainers").select("*").eq("stripe_subscription_id", subId).maybeSingle();
    if (findErr) throw findErr;
    if (!r) return new Response("ok");
    if (ev.type === "invoice.paid") {
      // Critical, in order. The ledger row is keyed on the Stripe event, so a retry cannot add a second one.
      const { error: ledgerErr } = await db.from("payments").insert({ workspace_id: r.workspace_id, contact_id: r.contact_id, retainer_id: r.id, amount: Number(o.amount_paid) / 100 || Number(r.amount_gbp), method: "card", reference: r.description, stripe_key: o.id });
      if (ledgerErr && ledgerErr.code !== "23505") throw ledgerErr;
      // Critical: one transaction in the database counts this event at most once (migration 0033, KD-163).
      const { data: counted, error: payErr } = await db.rpc("retainer_mark_paid", {
        p_retainer_id: r.id,
        p_event_id: eventId,
        p_paid_at: new Date().toISOString(),
      });
      if (payErr) throw payErr;
      if (counted === true) {
        // Non-critical effects, only after the first count. Failures are logged and not replayed (KD-163).
        await safely("retainer paid note", async () => {
          const { error } = await db.from("notes").insert({ workspace_id: r.workspace_id, contact_id: r.contact_id, body: `Retainer payment received: £${r.amount_gbp}` });
          if (error) throw error;
        });
        await safely("retainer paid activity", () => logActivity(r.workspace_id, "stripe", "retainer paid", "retainer", r.id, `£${r.amount_gbp}`));
        await safely("retainer paid trigger", () => fireTrigger(r.workspace_id, r.contact_id, { type: "invoice_paid" }));
      }
    } else if (ev.type === "invoice.payment_failed") {
      const { error } = await db.from("retainers").update({ status: "past_due" }).eq("id", r.id);
      if (error) throw error;
      await tagContact(db, r.workspace_id, r.contact_id, "payment-failed");
      await fireTrigger(r.workspace_id, r.contact_id, { type: "tag_added", tag: "payment-failed" });
      await notifyOwner(r.workspace_id, "Retainer payment failed", `£${r.amount_gbp}/month: ${r.description}. Stripe will retry automatically.`);
    } else {
      const { error } = await db.from("retainers").update({ status: "cancelled" }).eq("id", r.id);
      if (error) throw error;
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

// Run a non-critical side effect for invoice.paid only. Failures are logged and do not replay the counted payment (KD-163).
async function safely(label: string, fn: () => Promise<unknown>) {
  try {
    await fn();
  } catch (err) {
    console.error(`[stripe webhook] non-critical step failed: ${label}`, err);
  }
}

async function tagContact(db: ReturnType<typeof supabaseAdmin>, ws: string, contactId: string, tag: string) {
  const { data: c } = await db.from("contacts").select("tags").eq("id", contactId).eq("workspace_id", ws).single();
  if (c && !(c.tags ?? []).includes(tag)) await db.from("contacts").update({ tags: [...(c.tags ?? []), tag] }).eq("id", contactId);
}
