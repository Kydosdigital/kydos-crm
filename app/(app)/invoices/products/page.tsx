import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { Package, Plus } from "lucide-react";
import { Alert, EmptyState, Field, Page, PageHeader, TableCard } from "@/components/ui";
import { Modal } from "@/components/ui/modal";
import { BillingTabs } from "@/components/billing/tabs";
import { billingSettings } from "@/lib/accounting";
import { gbp } from "@/lib/money";
import { archiveProduct, saveProduct } from "../actions";

type P = { id: string; name: string; description: string | null; unit_price: number; vat_rate: number };

function ProductForm({ p, rate }: { p?: P; rate: number }) {
  return (
    <form action={saveProduct} className="grid grid-cols-2 gap-3">
      {p && <input type="hidden" name="id" value={p.id} />}
      <Field label="Name" className="col-span-2"><input name="name" required defaultValue={p?.name} className="input" /></Field>
      <Field label="Description" className="col-span-2"><input name="description" defaultValue={p?.description ?? ""} className="input" /></Field>
      <Field label="Price (£)"><input name="unit_price" type="number" step="0.01" min="0" required defaultValue={p?.unit_price} className="input" /></Field>
      <Field label="VAT rate %"><input name="vat_rate" type="number" step="0.5" min="0" max="100" defaultValue={p?.vat_rate ?? rate} className="input" /></Field>
      <button className="btn btn-primary col-span-2">Save</button>
    </form>
  );
}

export default async function Products({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const [{ data }, settings] = await Promise.all([
    db.from("products").select("*").eq("workspace_id", ws.id).eq("active", true).order("name"),
    billingSettings(db, ws.id),
  ]);
  const rate = Number(settings.default_vat_rate);
  return (
    <Page>
      <PageHeader title="Products and services" description="Save what you sell once, then add it to any invoice."
        actions={<Modal trigger={<><Plus aria-hidden />New product</>} title="New product or service"><ProductForm rate={rate} /></Modal>} />
      <BillingTabs current="/invoices/products" />
      {error && <Alert tone="warning">{error}</Alert>}
      <TableCard>
        <table className="table"><thead><tr><th>Name</th><th>Description</th><th className="num">Price</th><th className="num">VAT</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
          {((data ?? []) as P[]).map((p) => (
            <tr key={p.id}>
              <td className="font-semibold text-ink">{p.name}</td><td className="max-w-md truncate text-muted">{p.description}</td>
              <td className="num">{gbp(p.unit_price)}</td><td className="num">{settings.vat_registered ? `${Number(p.vat_rate)}%` : "n/a"}</td>
              <td><div className="flex justify-end gap-1">
                <Modal trigger="Edit" triggerClassName="btn btn-ghost btn-sm" title="Edit product"><ProductForm p={p} rate={rate} /></Modal>
                <form action={archiveProduct}><input type="hidden" name="id" value={p.id} /><button className="btn btn-ghost btn-sm">Archive</button></form>
              </div></td>
            </tr>
          ))}
        </tbody></table>
        {(data ?? []).length === 0 && <EmptyState icon={Package} title="No products yet">Add your services and prices to build invoices faster.</EmptyState>}
      </TableCard>
    </Page>
  );
}
