import { supabaseAdmin } from "@/lib/supabase/admin";
import { verifyPayToken, viewLink } from "@/lib/billing";
import { dueNow, pence } from "@/lib/money";
import { createPayLink, createRetainerLink, expireSession, openSessionUrl } from "@/lib/stripe";

// Public: the signed token in the emailed link is the only credential.
export async function GET(req: Request, { params }: { params: Promise<{ kind: string; id: string }> }) {
  const { kind, id } = await params;
  const token = new URL(req.url).searchParams.get("t") ?? "";
  if ((kind !== "invoice" && kind !== "retainer") || !verifyPayToken(kind, id, token)) return new Response("Not found", { status: 404 });
  const go = (url: string) => new Response(null, { status: 303, headers: { Location: url, "Cache-Control": "no-store" } });
  const say = (message: string, status = 200) => new Response(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
  const db = supabaseAdmin();
  const table = kind === "invoice" ? "invoices" : "retainers";
  const { data: row } = await db.from(table).select("*").eq("id", id).maybeSingle();
  if (!row) return say("Not found", 404);
  if (kind === "invoice") {
    if (row.status === "paid") return say("This invoice has already been paid. Thank you.");
    if (row.status === "void" || row.kind !== "invoice") return say("This invoice is no longer payable. Please reply to our email if you have a question.");
  } else if (row.status !== "pending") {
    // Never start a second subscription for a retainer that already has one.
    return say("This monthly plan is already set up or has been closed. Please reply to our email if you need to change your card.");
  }
  const { data: c } = await db.from("contacts").select("email").eq("id", row.contact_id).maybeSingle();
  try {
    if (kind === "invoice") {
      // The amount due now: the next instalment, or the balance.
      const due = dueNow(row);
      if (due.amount <= 0) return say("This invoice has already been paid. Thank you.");
      const open = row.stripe_session_id && row.stripe_session_amount === pence(due.amount) ? await openSessionUrl(row.stripe_session_id) : null;
      if (open) return go(open);
      if (row.stripe_session_id) await expireSession(row.stripe_session_id);
      // Keep the card only when the invoice belongs to an automatic series that has none yet.
      const { data: series } = row.recurring_id ? await db.from("recurring_invoices").select("auto_charge,stripe_payment_method_id,status").eq("id", row.recurring_id).maybeSingle() : { data: null };
      const s = await createPayLink({
        id: row.id, number: row.number, description: due.label ? `${due.label}: ${row.description}` : row.description, amount_gbp: due.amount, email: c?.email,
        saveCard: Boolean(series?.auto_charge && !series.stripe_payment_method_id && series.status === "active"), returnUrl: viewLink(row.id),
      });
      if (!s) return say("Online payment is not available yet. Please reply to our email.", 503);
      await db.from("invoices").update({ stripe_session_id: s.sessionId, stripe_session_amount: pence(due.amount) }).eq("id", row.id);
      return go(s.url);
    }
    const s = await createRetainerLink({ id: row.id, description: row.description, amount_gbp: row.amount_gbp, email: c?.email });
    return s ? go(s.url) : say("Online payment is not available yet. Please reply to our email.", 503);
  } catch (e) {
    console.error("pay link", kind, id, e);
    return say("We could not open the payment page. Please try again shortly.", 502);
  }
}
