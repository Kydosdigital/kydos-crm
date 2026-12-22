import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { Page, PageHeader } from "@/components/ui";
import { DocumentForm } from "@/components/billing/document-form";
import { formChoices } from "@/lib/billing-form";
import { today } from "@/lib/money";
import { saveDocument } from "../actions";

export default async function NewDocument({ searchParams }: { searchParams: Promise<{ contact?: string; kind?: string; repeat?: string }> }) {
  const { contact, kind, repeat } = await searchParams;
  const { ws } = await requireStaff();
  const c = await formChoices(await supabaseServer(), ws.id);
  return (
    <Page>
      <PageHeader title={repeat ? "New recurring invoice" : "New invoice or estimate"} back={{ href: repeat ? "/invoices/recurring" : "/invoices", label: repeat ? "Recurring" : "Invoices" }} />
      {repeat
        ? <RecurringForm c={c} contact={contact} />
        : <DocumentForm action={saveDocument} contacts={c.contacts} products={c.products} vat={c.vat} today={today()} defaults={{ contactId: contact, kind: kind === "estimate" ? "estimate" : "invoice", terms: c.settings.terms }} />}
    </Page>
  );
}

async function RecurringForm({ c, contact }: { c: Awaited<ReturnType<typeof formChoices>>; contact?: string }) {
  const { saveSeries } = await import("../actions");
  return <DocumentForm action={saveSeries} recurring contacts={c.contacts} products={c.products} vat={c.vat} today={today()} defaults={{ contactId: contact }} />;
}
