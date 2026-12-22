import Link from "next/link";
import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { Plus, Repeat } from "lucide-react";
import { Alert, EmptyState, Page, PageHeader, StatusBadge, TableCard } from "@/components/ui";
import { BillingTabs } from "@/components/billing/tabs";
import { gbp, totals, type DiscountType } from "@/lib/money";
import { forgetCard, setSeriesStatus } from "../actions";

const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default async function Recurring({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data } = await db.from("recurring_invoices").select("*, contacts(id,first_name,last_name,email)").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(500);
  return (
    <Page>
      <PageHeader title="Recurring invoices" description="Invoices raised for you on a repeating timetable. They go out on the morning of each date."
        actions={<Link href="/invoices/new?repeat=1" className="btn btn-primary"><Plus aria-hidden />New recurring</Link>} />
      <BillingTabs current="/invoices/recurring" />
      {error && <Alert tone="warning">{error}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      <TableCard>
        <table className="table"><thead><tr><th>Series</th><th>Client</th><th>Repeats</th><th className="num">Amount</th><th>Next</th><th className="num">Raised</th><th>Collection</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead><tbody>
          {(data ?? []).map((s) => {
            const c = s.contacts as { id: string; first_name: string | null; last_name: string | null; email: string | null } | null;
            const live = s.status === "active" || s.status === "paused";
            const button = (status: string, label: string) => <form action={setSeriesStatus}><input type="hidden" name="id" value={s.id} /><input type="hidden" name="status" value={status} /><button className="btn btn-ghost btn-sm">{label}</button></form>;
            return (
              <tr key={s.id}>
                <td className="max-w-xs truncate font-semibold text-ink">{s.title}</td>
                <td className="whitespace-nowrap">{c ? <Link className="link-quiet" href={`/contacts/${c.id}`}>{[c.first_name, c.last_name].filter(Boolean).join(" ") || c.email}</Link> : ""}</td>
                <td className="whitespace-nowrap">Every {s.interval_count > 1 ? `${s.interval_count} ${s.interval_unit}s` : s.interval_unit}</td>
                <td className="num font-semibold text-ink">{gbp(totals(s.items, s.discount_type as DiscountType, Number(s.discount_value), s.prices_include_vat).total)}</td>
                <td className="tabular whitespace-nowrap">{live ? day(s.next_date) : ""}</td>
                <td className="num">{s.generated_count}{s.max_count ? ` of ${s.max_count}` : ""}</td>
                <td className="whitespace-nowrap text-muted">{s.auto_charge ? (s.stripe_payment_method_id ? "Saved card" : "Card on first payment") : s.send_automatically ? "Email" : "Draft only"}</td>
                <td><StatusBadge status={s.status} /></td>
                <td><div className="flex items-center justify-end gap-1">
                  {s.status === "active" && button("paused", "Pause")}
                  {s.status === "paused" && button("active", "Resume")}
                  {live && button("cancelled", "Cancel")}
                  {s.auto_charge && <form action={forgetCard}><input type="hidden" name="id" value={s.id} /><button className="btn btn-ghost btn-sm">Stop auto-charge</button></form>}
                </div></td>
              </tr>
            );
          })}
        </tbody></table>
        {(data ?? []).length === 0 && <EmptyState icon={Repeat} title="No recurring invoices">Set one up for monthly fees you invoice. Card subscriptions billed by Stripe are under Retainers.</EmptyState>}
      </TableCard>
    </Page>
  );
}
