import Link from "next/link";
import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { Banknote, CircleCheck, Hourglass, Plus, TriangleAlert } from "lucide-react";
import { Alert, Badge, EmptyState, Page, PageHeader, Stat, StatusBadge, TableCard } from "@/components/ui";
import { BillingTabs } from "@/components/billing/tabs";
import { balanceOf, displayStatus, dueNow, gbp, today } from "@/lib/money";

const FILTERS = ["all", "draft", "sent", "overdue", "paid", "estimates", "void"] as const;

export default async function Invoices({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string; show?: string }> }) {
  const { error, ok, show = "all" } = await searchParams;
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data } = await db.from("invoices").select("*, contacts(id,first_name,last_name,email)").eq("workspace_id", ws.id).order("created_at", { ascending: false }).limit(1000);
  const on = today();
  const docs = (data ?? []).map((d) => ({ ...d, shown: displayStatus(d, on) }));
  const invoices = docs.filter((d) => d.kind === "invoice");
  const owed = invoices.filter((d) => d.status === "sent");
  const sum = (list: typeof docs, f: (d: (typeof docs)[number]) => number) => list.reduce((a, d) => a + f(d), 0);
  const month = on.slice(0, 7);
  const { data: received } = await db.from("payments").select("amount").eq("workspace_id", ws.id).gte("paid_at", `${month}-01`).limit(5000);
  const rows = docs.filter((d) => show === "all" ? d.status !== "void"
    : show === "estimates" ? d.kind === "estimate"
      : show === "sent" ? d.kind === "invoice" && d.status === "sent"
        : d.kind === "invoice" && d.shown === show);
  return (
    <Page>
      <PageHeader
        title="Invoices and estimates"
        description="Send itemised invoices and estimates, take card payments online and record money received any other way."
        actions={<Link href="/invoices/new" className="btn btn-primary"><Plus aria-hidden />New</Link>}
      />
      <BillingTabs current="/invoices" />
      {error && <Alert tone="warning">{error}</Alert>}
      {ok && <Alert tone="success">{ok}</Alert>}
      {!process.env.STRIPE_SECRET_KEY && <Alert tone="info">Online card payment is off until Stripe is connected. Invoices can still be sent and payments recorded by hand.</Alert>}
      <div className="mb-6 grid grid-cols-3 gap-4">
        <Stat label="Outstanding" value={gbp(sum(owed, balanceOf))} icon={Hourglass} tone="warning" />
        <Stat label="Overdue" value={gbp(sum(owed.filter((d) => d.shown === "overdue"), (d) => dueNow(d).amount))} icon={TriangleAlert} tone="danger" />
        <Stat label="Received this month" value={gbp((received ?? []).reduce((a, p) => a + Number(p.amount), 0))} icon={CircleCheck} tone="brand" />
      </div>
      <nav aria-label="Filter" className="mb-3 flex flex-wrap gap-1.5">
        {FILTERS.map((f) => <Link key={f} href={f === "all" ? "/invoices" : `/invoices?show=${f}`} aria-current={f === show ? "page" : undefined} className={`btn btn-sm capitalize ${f === show ? "btn-secondary" : "btn-ghost"}`}>{f === "sent" ? "Awaiting payment" : f}</Link>)}
      </nav>
      <TableCard>
        <table className="table"><thead><tr><th>Number</th><th>Client</th><th>Description</th><th>Due</th><th className="num">Total</th><th className="num">Balance</th><th>Status</th></tr></thead><tbody>
          {rows.map((i) => {
            const c = i.contacts as { id: string; first_name: string | null; last_name: string | null; email: string | null } | null;
            const due = i.kind === "invoice" && i.status !== "paid" ? dueNow(i).due_date : i.due_date;
            return (
              <tr key={i.id}>
                <td className="tabular whitespace-nowrap"><Link className="link-quiet" href={`/invoices/${i.id}`}>{i.number}</Link>{i.kind === "estimate" && <Badge tone="outline" className="ml-2">Estimate</Badge>}</td>
                <td className="whitespace-nowrap">{c ? <Link className="link-quiet" href={`/contacts/${c.id}`}>{[c.first_name, c.last_name].filter(Boolean).join(" ") || c.email}</Link> : ""}</td>
                <td className="max-w-xs truncate text-muted">{i.description}</td>
                <td className="tabular whitespace-nowrap">{due ? new Date(`${due}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : ""}</td>
                <td className="num font-semibold text-ink">{gbp(i.amount_gbp)}</td>
                <td className="num">{i.kind === "invoice" && i.status !== "void" ? gbp(balanceOf(i)) : ""}</td>
                <td><StatusBadge status={i.shown} /></td>
              </tr>
            );
          })}
        </tbody></table>
        {rows.length === 0 && <EmptyState icon={Banknote} title={show === "all" ? "No invoices yet" : "Nothing here"}>{show === "all" ? "Create your first invoice or estimate with the New button." : "No documents match this filter."}</EmptyState>}
      </TableCard>
    </Page>
  );
}
