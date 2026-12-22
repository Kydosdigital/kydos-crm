import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { csvCell } from "@/lib/csv-safe";

export async function GET() {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data } = await db.from("payments").select("*, contacts(first_name,last_name,email), invoices(number,amount_gbp,vat_amount)").eq("workspace_id", ws.id).order("paid_at", { ascending: false }).limit(10000);
  const rows = (data ?? []).map((p) => {
    const c = p.contacts as { first_name: string | null; last_name: string | null; email: string | null } | null;
    const i = p.invoices as { number: string; amount_gbp: number; vat_amount: number } | null;
    // The VAT share of this payment, in proportion to the invoice.
    const vat = i && Number(i.amount_gbp) > 0 ? Math.round(Number(p.amount) * Number(i.vat_amount) / Number(i.amount_gbp) * 100) / 100 : 0;
    return [p.paid_at.slice(0, 10), [c?.first_name, c?.last_name].filter(Boolean).join(" "), c?.email, i?.number ?? (p.retainer_id ? "Retainer" : ""), p.method, p.reference, Number(p.amount), vat];
  });
  const csv = [["Date", "Client", "Email", "Invoice", "Method", "Reference", "Amount GBP", "VAT GBP"], ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
  return new Response(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="payments.csv"`, "Cache-Control": "no-store" } });
}
