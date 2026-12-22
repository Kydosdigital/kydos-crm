import { notFound } from "next/navigation";
import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { ExternalLink } from "lucide-react";
import { Alert, Field, Page, PageHeader, StatusBadge } from "@/components/ui";
import { Modal } from "@/components/ui/modal";
import { DocumentForm } from "@/components/billing/document-form";
import { DocumentSheet } from "@/components/billing/document-sheet";
import { formChoices } from "@/lib/billing-form";
import { viewLink } from "@/lib/billing";
import { balanceOf, displayStatus, dueNow, gbp, today } from "@/lib/money";
import { addPayment, copyDocument, deleteDraft, emailDocument, messageDocument, saveDocument, voidDocument } from "../actions";

export default async function Document({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ error?: string; ok?: string; edit?: string }> }) {
  const { id } = await params;
  const { error, ok, edit } = await searchParams;
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data: d } = await db.from("invoices").select("*, contacts(id,first_name,last_name,email,company,phone)").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!d) notFound();
  const [{ data: payments }, { data: converted }, choices] = await Promise.all([
    db.from("payments").select("*").eq("invoice_id", d.id).order("paid_at"),
    db.from("invoices").select("id,number").eq("converted_from", d.id).maybeSingle(),
    formChoices(db, ws.id),
  ]);
  const estimate = d.kind === "estimate";
  const open = d.status === "draft" || d.status === "sent";
  const paid = Number(d.amount_paid);
  const editable = open && paid === 0 && !d.response;
  const balance = balanceOf(d);
  const hidden = <input type="hidden" name="id" value={d.id} />;
  const items = d.items?.length ? d.items : [{ description: d.description, qty: 1, unit_price: Number(d.amount_gbp), vat_rate: 0 }];
  const back = { href: "/invoices", label: "Invoices" };

  if (edit && editable) {
    return (
      <Page>
        <PageHeader title={`Edit ${d.number}`} back={{ href: `/invoices/${d.id}`, label: d.number }} />
        <DocumentForm action={saveDocument} contacts={choices.contacts} products={choices.products} vat={choices.vat} today={today()}
          defaults={{ id: d.id, contactId: d.contact_id, kind: d.kind, items, discountType: d.discount_type, discountValue: Number(d.discount_value), pricesIncludeVat: d.prices_include_vat, issueDate: d.issue_date, dueDate: d.due_date, notes: d.notes, terms: d.terms, schedule: d.schedule }} />
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        back={back}
        title={d.number}
        meta={<StatusBadge status={displayStatus(d)} />}
        description={d.viewed_at ? `Opened by the client on ${new Date(d.viewed_at).toLocaleDateString("en-GB", { timeZone: "Europe/London", dateStyle: "medium" })}.` : d.sent_at ? "Sent, not opened yet." : "Not sent yet."}
        actions={
          <>
            <a href={viewLink(d.id)} target="_blank" rel="noreferrer" className="btn btn-secondary">Client view<ExternalLink aria-hidden /></a>
            {open && <form action={emailDocument}>{hidden}<button className="btn btn-primary">{d.sent_at ? "Email again" : "Email"}</button></form>}
          </>
        }
      />
      {error && <Alert tone="warning">{error}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      {d.response && <Alert tone={d.response === "accepted" ? "success" : "warning"}>{d.response === "accepted" ? "Accepted" : "Declined"} by {d.response_name}.</Alert>}
      {converted && <Alert tone="info">Converted to <a className="link" href={`/invoices/${converted.id}`}>{converted.number}</a>.</Alert>}

      <div className="mb-5 flex flex-wrap items-center gap-2">
        {editable && <a href={`/invoices/${d.id}?edit=1`} className="btn btn-secondary btn-sm">Edit</a>}
        {estimate && d.status !== "void" && d.response !== "declined" && !converted && <form action={copyDocument}>{hidden}<input type="hidden" name="to" value="invoice" /><button className="btn btn-secondary btn-sm">Convert to invoice</button></form>}
        <form action={copyDocument}>{hidden}<button className="btn btn-ghost btn-sm">Duplicate</button></form>
        {!estimate && open && balance > 0 && (
          <Modal trigger="Record payment" triggerClassName="btn btn-secondary btn-sm" title="Record a payment" description={`Money received outside online checkout. Balance ${gbp(balance)}.`}>
            <form action={addPayment} className="grid grid-cols-2 gap-3">{hidden}
              <Field label="Amount (£)"><input name="amount" type="number" step="0.01" min="0.01" max={balance} defaultValue={dueNow(d).amount} required className="input" /></Field>
              <Field label="Method"><select name="method" className="select"><option value="bank">Bank transfer</option><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="card">Card taken elsewhere</option><option value="other">Other</option></select></Field>
              <Field label="Date received"><input name="paid_on" type="date" defaultValue={today()} max={today()} className="input" /></Field>
              <Field label="Reference"><input name="reference" className="input" /></Field>
              <button className="btn btn-primary col-span-2">Record payment</button>
            </form>
          </Modal>
        )}
        {paid > 0 && (
          <Modal trigger="Record refund" triggerClassName="btn btn-ghost btn-sm" title="Record a refund" description="This only records it here. Send card refunds from Stripe, which records them automatically.">
            <form action={addPayment} className="grid grid-cols-2 gap-3">{hidden}<input type="hidden" name="direction" value="refund" />
              <Field label="Amount (£)"><input name="amount" type="number" step="0.01" min="0.01" max={paid} required className="input" /></Field>
              <Field label="Method"><select name="method" className="select"><option value="bank">Bank transfer</option><option value="cash">Cash</option><option value="cheque">Cheque</option><option value="other">Other</option></select></Field>
              <Field label="Reference" className="col-span-2"><input name="reference" className="input" /></Field>
              <button className="btn btn-primary col-span-2">Record refund</button>
            </form>
          </Modal>
        )}
        {open && d.contacts?.phone && <form action={messageDocument} className="flex items-center gap-1">{hidden}<button name="channel" value="sms" className="btn btn-ghost btn-sm">Text link</button><button name="channel" value="whatsapp" className="btn btn-ghost btn-sm">WhatsApp link</button></form>}
        {open && paid === 0 && <form action={voidDocument}>{hidden}<button className="btn btn-ghost btn-sm">Void</button></form>}
        {d.status === "draft" && !d.sent_at && paid === 0 && <form action={deleteDraft}>{hidden}<button className="btn btn-ghost btn-sm">Delete draft</button></form>}
      </div>

      <DocumentSheet ws={ws} doc={{ ...d, items }} contact={d.contacts} settings={choices.settings} payments={payments ?? []} />
    </Page>
  );
}
