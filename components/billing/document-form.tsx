"use client";

import { startTransition, useActionState, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { buildSchedule, gbp, totals, type DiscountType, type Instalment, type Item } from "@/lib/money";

type Contact = { id: string; label: string };
type Product = { id: string; name: string; description: string | null; unit_price: number; vat_rate: number };
type Row = { key: number; description: string; qty: string; unit_price: string; vat_rate: string };
type Part = { key: number; label: string; value: string; unit: "percent" | "amount"; due_date: string };

export type DocumentDefaults = {
  id?: string; contactId?: string; kind?: "invoice" | "estimate"; items?: Item[]; discountType?: DiscountType; discountValue?: number;
  pricesIncludeVat?: boolean; issueDate?: string; dueDate?: string | null; notes?: string | null; terms?: string | null; schedule?: Instalment[];
};

export function DocumentForm({ action, contacts, products, vat, defaults = {}, recurring, today }: {
  action: (prev: { error: string } | null, fd: FormData) => Promise<{ error: string }>;
  contacts: Contact[]; products: Product[]; vat: { registered: boolean; rate: number; dueDays: number };
  defaults?: DocumentDefaults; recurring?: boolean; today: string;
}) {
  const [state, submit, pending] = useActionState(action, null);
  const blank = (key: number): Row => ({ key, description: "", qty: "1", unit_price: "", vat_rate: String(vat.rate) });
  const [rows, setRows] = useState<Row[]>(() => defaults.items?.length
    ? defaults.items.map((i, n) => ({ key: n, description: i.description, qty: String(i.qty), unit_price: String(i.unit_price), vat_rate: String(i.vat_rate) }))
    : [blank(0)]);
  const [parts, setParts] = useState<Part[]>(() => (defaults.schedule ?? []).map((s, n) => ({ key: n, label: s.label, value: String(s.amount), unit: "amount", due_date: s.due_date ?? "" })));
  const [kind, setKind] = useState(defaults.kind ?? "invoice");
  const [discountType, setDiscountType] = useState<DiscountType>(defaults.discountType ?? "none");
  const [discountValue, setDiscountValue] = useState(String(defaults.discountValue || ""));
  const [inclusive, setInclusive] = useState(Boolean(defaults.pricesIncludeVat));
  const [next, setNext] = useState(100);
  const key = () => { setNext(next + 1); return next; };

  const items: Item[] = rows.map((r) => ({ description: r.description, qty: Number(r.qty) || 0, unit_price: Number(r.unit_price) || 0, vat_rate: vat.registered ? Number(r.vat_rate) || 0 : 0 }))
    .filter((i) => i.description && i.qty > 0);
  const t = totals(items, discountType, Number(discountValue) || 0, vat.registered && inclusive);
  const plan = parts.map((p) => ({ label: p.label, value: Number(p.value) || 0, unit: p.unit, due_date: p.due_date }));
  const built = buildSchedule(t.total, plan);
  const set = (k: number, field: keyof Row, value: string) => setRows((all) => all.map((r) => (r.key === k ? { ...r, [field]: value } : r)));
  const setPart = (k: number, field: keyof Part, value: string) => setParts((all) => all.map((p) => (p.key === k ? { ...p, [field]: value } : p)));
  const addProduct = (id: string) => {
    const p = products.find((x) => x.id === id);
    if (!p) return;
    const row = { key: key(), description: p.description ? `${p.name}: ${p.description}` : p.name, qty: "1", unit_price: String(p.unit_price), vat_rate: String(p.vat_rate) };
    setRows((all) => [...all.filter((r) => r.description || r.unit_price), row]);
  };

  // Submitted by hand: a form `action` would blank the unmanaged fields after a validation message.
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => submit(fd));
  };

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5">
      {defaults.id && <><input type="hidden" name="id" value={defaults.id} /><input type="hidden" name="kind" value={kind} /></>}
      <input type="hidden" name="items" value={JSON.stringify(rows.map(({ key: _k, ...r }) => r))} />
      <input type="hidden" name="schedule" value={JSON.stringify(plan)} />
      {state?.error && <div role="alert" className="alert alert-danger">{state.error}</div>}

      <div className="card grid grid-cols-4 gap-3 p-5">
        <label className="col-span-2 block"><span className="label">Contact</span>
          <select name="contact_id" required defaultValue={defaults.contactId ?? ""} className="select"><option value="">Choose contact</option>{contacts.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        {recurring ? (
          <>
            <label className="col-span-2 block"><span className="label">Name for this series</span><input name="title" className="input" placeholder="e.g. Monthly social media management" /></label>
            <label className="block"><span className="label">Repeat every</span><input name="interval_count" type="number" min={1} max={52} defaultValue={1} className="input" /></label>
            <label className="block"><span className="label">Period</span><select name="interval_unit" defaultValue="month" className="select"><option value="day">Days</option><option value="week">Weeks</option><option value="month">Months</option><option value="year">Years</option></select></label>
            <label className="block"><span className="label">First invoice date</span><input name="start_date" type="date" min={today} defaultValue={today} className="input" /></label>
            <label className="block"><span className="label">Days to pay</span><input name="due_days" type="number" min={0} max={365} defaultValue={vat.dueDays} className="input" /></label>
            <label className="block"><span className="label">End date (optional)</span><input name="end_date" type="date" min={today} className="input" /></label>
            <label className="block"><span className="label">Stop after (invoices, optional)</span><input name="max_count" type="number" min={1} className="input" /></label>
            <label className="check-row col-span-2 self-end"><input type="checkbox" name="send_automatically" defaultChecked className="checkbox" /><span>Email each invoice automatically</span></label>
            <label className="check-row col-span-4"><input type="checkbox" name="auto_charge" className="checkbox" /><span>Charge the client&apos;s card automatically. Their card is saved when they pay the first invoice by card, and they are told this on the payment page.</span></label>
          </>
        ) : (
          <>
            <label className="block"><span className="label">Type</span><select name="kind" value={kind} disabled={Boolean(defaults.id)} onChange={(e) => setKind(e.target.value as "invoice" | "estimate")} className="select"><option value="invoice">Invoice</option><option value="estimate">Estimate</option></select></label>
            <span />
            <label className="block"><span className="label">Issue date</span><input name="issue_date" type="date" defaultValue={defaults.issueDate ?? today} className="input" /></label>
            <label className="block"><span className="label">{kind === "estimate" ? "Valid until (optional)" : "Due date"}</span><input name="due_date" type="date" defaultValue={defaults.dueDate ?? ""} className="input" />{kind === "invoice" && <span className="hint">Blank means {vat.dueDays} days</span>}</label>
          </>
        )}
      </div>

      <div className="card p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold text-ink">Lines</h2>
          {products.length > 0 && <select aria-label="Add a product" value="" onChange={(e) => addProduct(e.target.value)} className="select input-sm !w-64"><option value="">Add a saved product</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name} ({gbp(p.unit_price)})</option>)}</select>}
        </div>
        <div className="flex flex-col gap-2">
          {rows.map((r, n) => (
            <div key={r.key} className="flex items-start gap-2">
              <input aria-label={`Description, line ${n + 1}`} value={r.description} onChange={(e) => set(r.key, "description", e.target.value)} placeholder="Description" className="input flex-1" />
              <input aria-label={`Quantity, line ${n + 1}`} value={r.qty} onChange={(e) => set(r.key, "qty", e.target.value)} type="number" min="0" step="0.01" placeholder="Qty" className="input !w-20" />
              <input aria-label={`Unit price, line ${n + 1}`} value={r.unit_price} onChange={(e) => set(r.key, "unit_price", e.target.value)} type="number" min="0" step="0.01" placeholder="Price (£)" className="input !w-32" />
              {vat.registered && <input aria-label={`VAT rate, line ${n + 1}`} value={r.vat_rate} onChange={(e) => set(r.key, "vat_rate", e.target.value)} type="number" min="0" max="100" step="0.5" placeholder="VAT %" className="input !w-20" />}
              <span className="tabular w-24 shrink-0 pt-2 text-right text-[13px] font-semibold text-ink">{gbp((Number(r.qty) || 0) * (Number(r.unit_price) || 0))}</span>
              <button type="button" aria-label={`Remove line ${n + 1}`} disabled={rows.length === 1} onClick={() => setRows(rows.filter((x) => x.key !== r.key))} className="btn btn-ghost btn-sm btn-icon mt-0.5"><X /></button>
            </div>
          ))}
        </div>
        <button type="button" className="btn btn-secondary btn-sm mt-3" onClick={() => setRows([...rows, blank(key())])}><Plus aria-hidden />Add line</button>

        <div className="mt-5 flex flex-wrap items-end justify-between gap-4 border-t border-line pt-4">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block"><span className="label">Discount</span><select name="discount_type" value={discountType} onChange={(e) => setDiscountType(e.target.value as DiscountType)} className="select !w-36"><option value="none">None</option><option value="percent">Percentage</option><option value="flat">Amount (£)</option></select></label>
            {discountType !== "none" && <label className="block"><span className="label">{discountType === "percent" ? "Percent off" : "Pounds off"}</span><input name="discount_value" value={discountValue} onChange={(e) => setDiscountValue(e.target.value)} type="number" min="0" step="0.01" className="input !w-28" /></label>}
            {vat.registered && <label className="check-row pb-2"><input type="checkbox" name="prices_include_vat" checked={inclusive} onChange={(e) => setInclusive(e.target.checked)} className="checkbox" /><span>Prices include VAT</span></label>}
          </div>
          <dl className="tabular min-w-56 text-[13px]">
            <div className="flex justify-between gap-8"><dt className="text-muted">Subtotal</dt><dd>{gbp(t.subtotal)}</dd></div>
            {t.discount > 0 && <div className="flex justify-between gap-8"><dt className="text-muted">Discount</dt><dd>-{gbp(t.discount)}</dd></div>}
            {vat.registered && <div className="flex justify-between gap-8"><dt className="text-muted">{inclusive ? "Includes VAT" : "VAT"}</dt><dd>{gbp(t.vat)}</dd></div>}
            <div className="mt-1 flex justify-between gap-8 text-base font-semibold text-ink"><dt>Total</dt><dd>{gbp(t.total)}</dd></div>
          </dl>
        </div>
      </div>

      {!recurring && (
        <div className="card p-5">
          <h2 className="text-[15px] font-semibold text-ink">Deposit and instalments (optional)</h2>
          <p className="mb-3 mt-0.5 text-[13px] text-muted">Split the total into parts. The client is asked to pay one part at a time.</p>
          {parts.map((p, n) => (
            <div key={p.key} className="mb-2 flex flex-wrap items-center gap-2">
              <input aria-label={`Instalment ${n + 1} name`} value={p.label} onChange={(e) => setPart(p.key, "label", e.target.value)} placeholder={n === 0 ? "Deposit" : `Instalment ${n + 1}`} className="input !w-52" />
              <input aria-label={`Instalment ${n + 1} value`} value={p.value} onChange={(e) => setPart(p.key, "value", e.target.value)} type="number" min="0" step="0.01" className="input !w-28" />
              <select aria-label={`Instalment ${n + 1} unit`} value={p.unit} onChange={(e) => setPart(p.key, "unit", e.target.value)} className="select !w-24"><option value="percent">%</option><option value="amount">£</option></select>
              <input aria-label={`Instalment ${n + 1} due date`} value={p.due_date} onChange={(e) => setPart(p.key, "due_date", e.target.value)} type="date" className="input !w-44" />
              <button type="button" aria-label={`Remove instalment ${n + 1}`} onClick={() => setParts(parts.filter((x) => x.key !== p.key))} className="btn btn-ghost btn-sm btn-icon"><X /></button>
            </div>
          ))}
          {parts.length > 0 && "error" in built && <p className="mb-2 text-[13px] text-danger-ink">{built.error}</p>}
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setParts(parts.length ? [...parts, { key: key(), label: "", value: "", unit: "percent", due_date: "" }] : [{ key: key(), label: "Deposit", value: "50", unit: "percent", due_date: today }, { key: key() + 1, label: "Balance", value: "50", unit: "percent", due_date: "" }])}><Plus aria-hidden />{parts.length ? "Add instalment" : "Split into instalments"}</button>
        </div>
      )}

      <div className="card grid grid-cols-2 gap-3 p-5">
        <label className="block"><span className="label">Note to client</span><textarea name="notes" rows={3} defaultValue={defaults.notes ?? ""} className="textarea" /></label>
        {!recurring && <label className="block"><span className="label">Terms</span><textarea name="terms" rows={3} defaultValue={defaults.terms ?? ""} className="textarea" /></label>}
      </div>

      <div className="flex flex-wrap justify-end gap-2">
        {recurring ? <button className="btn btn-primary" disabled={pending}>{pending ? "Saving" : "Start recurring invoice"}</button> : (
          <>
            <button name="then" value="save" className="btn btn-secondary" disabled={pending}>Save without sending</button>
            <button name="then" value="send" className="btn btn-primary" disabled={pending}>{pending ? "Saving" : "Save and email"}</button>
          </>
        )}
      </div>
    </form>
  );
}
