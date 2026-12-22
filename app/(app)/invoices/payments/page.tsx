import Link from "next/link";
import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { Download, Wallet } from "lucide-react";
import { EmptyState, Page, PageHeader, TableCard } from "@/components/ui";
import { BillingTabs } from "@/components/billing/tabs";
import { gbp } from "@/lib/money";

export default async function Payments() {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data } = await db.from("payments").select("*, contacts(id,first_name,last_name,email), invoices(id,number)").eq("workspace_id", ws.id).order("paid_at", { ascending: false }).limit(500);
  return (
    <Page>
      <PageHeader title="Payments" description="Every payment and refund, newest first." actions={<a href="/invoices/payments/export" download className="btn btn-secondary"><Download aria-hidden />Download CSV</a>} />
      <BillingTabs current="/invoices/payments" />
      <TableCard>
        <table className="table"><thead><tr><th>Date</th><th>Client</th><th>For</th><th>Method</th><th>Reference</th><th className="num">Amount</th></tr></thead><tbody>
          {(data ?? []).map((p) => {
            const c = p.contacts as { id: string; first_name: string | null; last_name: string | null; email: string | null } | null;
            const i = p.invoices as { id: string; number: string } | null;
            return (
              <tr key={p.id}>
                <td className="tabular whitespace-nowrap">{new Date(p.paid_at).toLocaleDateString("en-GB", { timeZone: "Europe/London", dateStyle: "medium" })}</td>
                <td>{c ? <Link className="link-quiet" href={`/contacts/${c.id}`}>{[c.first_name, c.last_name].filter(Boolean).join(" ") || c.email}</Link> : ""}</td>
                <td>{i ? <Link className="link-quiet" href={`/invoices/${i.id}`}>{i.number}</Link> : p.retainer_id ? "Retainer" : ""}</td>
                <td className="capitalize">{p.method === "bank" ? "Bank transfer" : p.method}</td>
                <td className="max-w-xs truncate text-muted">{p.reference}</td>
                <td className="num font-semibold text-ink">{gbp(p.amount)}</td>
              </tr>
            );
          })}
        </tbody></table>
        {(data ?? []).length === 0 && <EmptyState icon={Wallet} title="No payments yet">Card payments appear here automatically. Record bank and cash payments on the invoice.</EmptyState>}
      </TableCard>
    </Page>
  );
}
