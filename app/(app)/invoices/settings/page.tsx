import { requireAdmin } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { Alert, Field, Page, PageHeader } from "@/components/ui";
import { BillingTabs } from "@/components/billing/tabs";
import { billingSettings } from "@/lib/accounting";
import { saveBillingSettings } from "../actions";

export default async function BillingSettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const { ws } = await requireAdmin();
  const s = await billingSettings(await supabaseServer(), ws.id);
  const check = (name: string, on: boolean, label: string) => <label className="check-row col-span-2"><input type="checkbox" name={name} defaultChecked={on} className="checkbox" /><span>{label}</span></label>;
  return (
    <Page>
      <PageHeader title="Billing settings" description="VAT, numbering, terms, reminders and late fees." />
      <BillingTabs current="/invoices/settings" />
      {error && <Alert tone="warning">{error}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      <form action={saveBillingSettings} className="flex max-w-3xl flex-col gap-5">
        <section className="card grid grid-cols-2 gap-3 p-5">
          <h2 className="col-span-2 text-[15px] font-semibold text-ink">VAT</h2>
          {check("vat_registered", s.vat_registered, "This business is VAT registered. Adds VAT to new invoices and estimates.")}
          <Field label="VAT number"><input name="vat_number" defaultValue={s.vat_number ?? ""} className="input" /></Field>
          <Field label="Usual VAT rate %"><input name="default_vat_rate" type="number" step="0.5" min="0" max="100" defaultValue={Number(s.default_vat_rate)} className="input" /></Field>
        </section>
        <section className="card grid grid-cols-2 gap-3 p-5">
          <h2 className="col-span-2 text-[15px] font-semibold text-ink">Numbering and wording</h2>
          <Field label="Invoice prefix"><input name="invoice_prefix" defaultValue={s.invoice_prefix} className="input" /></Field>
          <Field label="Estimate prefix"><input name="estimate_prefix" defaultValue={s.estimate_prefix} className="input" /></Field>
          <Field label="Days to pay"><input name="due_days" type="number" min="0" max="365" defaultValue={s.due_days} className="input" /></Field>
          <span />
          <Field label="Default terms" className="col-span-2"><textarea name="terms" rows={3} defaultValue={s.terms ?? ""} className="textarea" /></Field>
          <Field label="Other ways to pay (shown on invoices, for example your bank details)" className="col-span-2"><textarea name="payment_instructions" rows={3} defaultValue={s.payment_instructions ?? ""} className="textarea" /></Field>
        </section>
        <section className="card grid grid-cols-2 gap-3 p-5">
          <h2 className="col-span-2 text-[15px] font-semibold text-ink">Payment reminders</h2>
          {check("reminders_enabled", s.reminders_enabled, "Email clients automatically about unpaid invoices")}
          <Field label="Days from the due date (negative is before)" className="col-span-2"><input name="reminder_offsets" defaultValue={s.reminder_offsets.join(", ")} className="input" /></Field>
        </section>
        <section className="card grid grid-cols-2 gap-3 p-5">
          <h2 className="col-span-2 text-[15px] font-semibold text-ink">Late fees</h2>
          {check("late_fee_enabled", s.late_fee_enabled, "Add a one-off fee to overdue invoices issued from today. State the fee in your terms.")}
          <Field label="Fee type"><select name="late_fee_type" defaultValue={s.late_fee_type} className="select"><option value="flat">Fixed amount (£)</option><option value="percent">Percentage of the balance</option></select></Field>
          <Field label="Fee"><input name="late_fee_value" type="number" step="0.01" min="0" defaultValue={Number(s.late_fee_value)} className="input" /></Field>
          <Field label="Days of grace after the due date"><input name="late_fee_grace_days" type="number" min="0" max="365" defaultValue={s.late_fee_grace_days} className="input" /></Field>
        </section>
        <button className="btn btn-primary self-start">Save settings</button>
      </form>
    </Page>
  );
}
