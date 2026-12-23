// The invoice or estimate as a document. Used by the staff page and the client's page, and it is what prints.
import { balanceOf, gbp, pence, type Instalment, type Item } from "@/lib/money";

type Doc = {
  number: string; kind: string; status: string; issue_date: string; due_date: string | null; items: Item[]; notes: string | null; terms: string | null;
  subtotal: number | null; discount_amount: number; vat_amount: number; late_fee: number; amount_gbp: number; amount_paid: number; prices_include_vat: boolean; schedule: Instalment[];
};
type Ws = { name: string; business_address: string | null; logo_url: string | null; brand_color: string | null };
type Contact = { first_name: string | null; last_name: string | null; email: string | null; company?: string | null } | null;
type Settings = { vat_registered: boolean; vat_number: string | null; payment_instructions: string | null };
type Payment = { id: string; amount: number; method: string; paid_at: string };

const day = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "long", year: "numeric" });
const METHOD: Record<string, string> = { card: "card", bank: "bank transfer", cash: "cash", cheque: "cheque", other: "other" };

export function brandColour(c: string | null | undefined) {
  return /^#[0-9a-fA-F]{6}$/.test(c ?? "") ? c! : "#8f0000";
}

export function DocumentSheet({ ws, doc, contact, settings, payments }: { ws: Ws; doc: Doc; contact: Contact; settings: Settings; payments: Payment[] }) {
  const estimate = doc.kind === "estimate";
  const showVat = Number(doc.vat_amount) > 0;
  const subtotal = doc.subtotal ?? Number(doc.amount_gbp) - Number(doc.late_fee);
  // Running total of the instalments up to and including each one, in pence.
  const upTo = (doc.schedule ?? []).map((_, n) => doc.schedule.slice(0, n + 1).reduce((a, s) => a + pence(s.amount), 0));
  return (
    <article className="card overflow-hidden bg-white shadow-md print:border-0 print:shadow-none">
      <header className="flex items-center justify-between gap-4 px-8 py-5 text-white [print-color-adjust:exact]" style={{ background: brandColour(ws.brand_color) }}>
        {ws.logo_url ? <img src={ws.logo_url} alt={ws.name} className="h-10" /> : <b className="text-xl font-semibold tracking-tight">{ws.name}</b>}
        <span className="text-[13px] font-semibold uppercase tracking-[0.14em]">{estimate ? "Estimate" : showVat ? "VAT invoice" : "Invoice"}</span>
      </header>
      <div className="px-8 pb-8 pt-7 text-[13px]">
        <div className="flex flex-wrap justify-between gap-6">
          <div>
            <p className="eyebrow mb-1">{estimate ? "For" : "Bill to"}</p>
            <p className="font-semibold text-ink">{[contact?.first_name, contact?.last_name].filter(Boolean).join(" ") || contact?.email}</p>
            {contact?.company && <p>{contact.company}</p>}
            {contact?.email && <p className="text-muted">{contact.email}</p>}
          </div>
          <div className="text-right">
            <p className="font-semibold text-ink">{ws.name}</p>
            {ws.business_address && <p className="whitespace-pre-line text-muted">{ws.business_address}</p>}
            {settings.vat_registered && settings.vat_number && <p className="text-muted">VAT number {settings.vat_number}</p>}
            <dl className="tabular mt-2">
              <div><dt className="inline text-muted">Number: </dt><dd className="inline font-semibold">{doc.number}</dd></div>
              <div><dt className="inline text-muted">Date: </dt><dd className="inline">{day(doc.issue_date)}</dd></div>
              {doc.due_date && <div><dt className="inline text-muted">{estimate ? "Valid until: " : "Due: "}</dt><dd className="inline">{day(doc.due_date)}</dd></div>}
            </dl>
          </div>
        </div>

        <table className="table mt-6"><thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th>{showVat && <th className="num">VAT</th>}<th className="num">Amount</th></tr></thead>
          <tbody>{doc.items.map((i, n) => (
            <tr key={n}><td className="whitespace-pre-line">{i.description}</td><td className="num">{i.qty}</td><td className="num">{gbp(i.unit_price)}</td>{showVat && <td className="num">{i.vat_rate}%</td>}<td className="num">{gbp(Math.round(pence(i.unit_price) * i.qty) / 100)}</td></tr>
          ))}</tbody></table>

        <dl className="tabular ml-auto mt-4 w-full max-w-xs">
          <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd>{gbp(subtotal)}</dd></div>
          {Number(doc.discount_amount) > 0 && <div className="flex justify-between"><dt className="text-muted">Discount</dt><dd>-{gbp(doc.discount_amount)}</dd></div>}
          {showVat && <div className="flex justify-between"><dt className="text-muted">{doc.prices_include_vat ? "Includes VAT" : "VAT"}</dt><dd>{gbp(doc.vat_amount)}</dd></div>}
          {Number(doc.late_fee) > 0 && <div className="flex justify-between"><dt className="text-muted">Late fee</dt><dd>{gbp(doc.late_fee)}</dd></div>}
          <div className="mt-1 flex justify-between border-t border-line pt-1 text-base font-semibold text-ink"><dt>Total</dt><dd>{gbp(doc.amount_gbp)}</dd></div>
          {!estimate && Number(doc.amount_paid) !== 0 && <div className="flex justify-between"><dt className="text-muted">Paid</dt><dd>{gbp(doc.amount_paid)}</dd></div>}
          {!estimate && doc.status !== "void" && <div className="flex justify-between font-semibold text-ink"><dt>Balance due</dt><dd>{gbp(balanceOf(doc))}</dd></div>}
        </dl>

        {doc.schedule?.length > 0 && (
          <section className="mt-6">
            <p className="eyebrow mb-1">Payment schedule</p>
            {doc.schedule.map((s, n) => {
              return <p key={n} className="tabular flex justify-between border-b border-line py-1"><span>{s.label}{s.due_date ? `, due ${day(s.due_date)}` : ""}</span><span>{gbp(s.amount)}{pence(doc.amount_paid) >= upTo[n] ? " (paid)" : ""}</span></p>;
            })}
          </section>
        )}
        {payments.length > 0 && (
          <section className="mt-6">
            <p className="eyebrow mb-1">Payments received</p>
            {payments.map((p) => <p key={p.id} className="tabular flex justify-between border-b border-line py-1"><span>{day(p.paid_at)}, {Number(p.amount) < 0 ? "refund, " : ""}{METHOD[p.method] ?? p.method}</span><span>{gbp(p.amount)}</span></p>)}
          </section>
        )}
        {doc.notes && <section className="mt-6"><p className="eyebrow mb-1">Note</p><p className="whitespace-pre-line">{doc.notes}</p></section>}
        {!estimate && settings.payment_instructions && <section className="mt-6"><p className="eyebrow mb-1">Other ways to pay</p><p className="whitespace-pre-line">{settings.payment_instructions}</p></section>}
        {doc.terms && <section className="mt-6"><p className="eyebrow mb-1">Terms</p><p className="whitespace-pre-line text-muted">{doc.terms}</p></section>}
      </div>
    </article>
  );
}
