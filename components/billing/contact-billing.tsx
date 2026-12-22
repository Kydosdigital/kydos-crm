import Link from "next/link";
import { Receipt } from "lucide-react";
import { CardTitle, StatusBadge } from "@/components/ui";
import { supabaseServer } from "@/lib/supabase/server";
import { balanceOf, displayStatus, gbp } from "@/lib/money";

/** A contact's invoices and estimates, with what they still owe. Row security limits it to the viewer's workspace. */
export async function ContactBilling({ contactId, wsId }: { contactId: string; wsId: string }) {
  const db = await supabaseServer();
  const { data } = await db.from("invoices").select("*").eq("workspace_id", wsId).eq("contact_id", contactId).order("created_at", { ascending: false }).limit(100);
  const docs = data ?? [];
  const owed = docs.filter((d) => d.kind === "invoice" && d.status === "sent").reduce((a, d) => a + balanceOf(d), 0);
  return (
    <div className="card p-4">
      <CardTitle icon={Receipt} aside={<Link href={`/invoices/new?contact=${contactId}`} className="link text-xs">New invoice</Link>}>Billing</CardTitle>
      {owed > 0 && <p className="mb-2 text-[13px] text-ink-2">{gbp(owed)} outstanding</p>}
      {docs.slice(0, 6).map((d) => (
        <p key={d.id} className="flex items-center justify-between gap-2 py-1 text-[13px]">
          <Link href={`/invoices/${d.id}`} className="link-quiet tabular">{d.number}</Link>
          <span className="tabular ml-auto">{gbp(d.amount_gbp)}</span>
          <StatusBadge status={displayStatus(d)} />
        </p>
      ))}
      {!docs.length && <p className="text-[13px] text-muted">Nothing raised for this contact yet.</p>}
    </div>
  );
}
