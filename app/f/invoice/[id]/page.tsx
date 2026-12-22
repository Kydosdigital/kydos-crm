import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { verifyPayToken, payLink } from "@/lib/billing";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { billingSettings } from "@/lib/accounting";
import { dueNow, gbp } from "@/lib/money";
import { brandColour, DocumentSheet } from "@/components/billing/document-sheet";
import { PrintButton } from "@/components/billing/print-button";
import { respondToEstimate } from "./actions";

// The link carries its own credential, so keep it out of search engines and referrers.
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };

export default async function ClientDocument({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ t?: string }> }) {
  const { id } = await params;
  const { t = "" } = await searchParams;
  if (!verifyPayToken("invoice", id, t)) notFound();
  const db = supabaseAdmin();
  const { data: d } = await db.from("invoices").select("*").eq("id", id).maybeSingle();
  if (!d) notFound();
  const [{ data: ws }, { data: contact }, { data: payments }, settings] = await Promise.all([
    db.from("workspaces").select("name,business_address,logo_url,brand_color").eq("id", d.workspace_id).single(),
    db.from("contacts").select("first_name,last_name,email,company").eq("id", d.contact_id).maybeSingle(),
    db.from("payments").select("id,amount,method,paid_at").eq("invoice_id", d.id).order("paid_at"),
    billingSettings(db, d.workspace_id),
  ]);
  if (!ws) notFound();
  // Recorded after the email has gone, so a staff preview of a draft does not count.
  if (d.sent_at && !d.viewed_at) await db.from("invoices").update({ viewed_at: new Date().toISOString() }).eq("id", d.id).is("viewed_at", null);
  const open = d.status === "draft" || d.status === "sent";
  const due = dueNow(d);
  const items = d.items?.length ? d.items : [{ description: d.description, qty: 1, unit_price: Number(d.amount_gbp), vat_rate: 0 }];
  const colour = brandColour(ws.brand_color);
  return (
    <div data-theme="light" className="min-h-screen bg-canvas py-8 text-ink print:bg-white print:py-0">
      <div className="mx-auto max-w-[760px] px-4">
        <div className="mb-4 flex flex-wrap items-center justify-end gap-2 print:hidden">
          <PrintButton />
          {d.kind === "invoice" && open && due.amount > 0 && process.env.STRIPE_SECRET_KEY && (
            <a href={payLink("invoice", d.id)} className="btn btn-lg font-semibold text-white shadow-sm" style={{ background: colour }}>Pay {gbp(due.amount)} by card</a>
          )}
        </div>
        {d.status === "void" && <p className="alert alert-warning mb-4">This document has been cancelled.</p>}
        {d.status === "paid" && <p className="alert alert-success mb-4">Paid in full. Thank you.</p>}
        <DocumentSheet ws={ws} doc={{ ...d, items }} contact={contact} settings={settings} payments={payments ?? []} />
        {d.kind === "estimate" && d.response && <p className="alert mt-4">{d.response === "accepted" ? `Accepted by ${d.response_name}. Thank you, we will be in touch.` : "You declined this estimate. If that was a mistake, just reply to our email."}</p>}
        {d.kind === "estimate" && open && !d.response && (
          <form action={respondToEstimate} className="card mt-4 flex flex-col gap-3 p-6 print:hidden">
            <input type="hidden" name="id" value={d.id} /><input type="hidden" name="token" value={t} />
            <p className="text-base font-semibold text-ink">Happy to go ahead?</p>
            <input name="name" placeholder="Your full name" aria-label="Your full name" autoComplete="name" className="input" />
            <div className="flex gap-2">
              <button name="action" value="accept" className="btn font-semibold text-white" style={{ background: colour }}>Accept estimate</button>
              <button name="action" value="decline" className="btn btn-secondary">Decline</button>
            </div>
            <p className="hint">Type your full name to accept.</p>
          </form>
        )}
      </div>
    </div>
  );
}
