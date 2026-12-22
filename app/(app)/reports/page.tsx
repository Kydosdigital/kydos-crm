import { requireWorkspace } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PoundSterling, CalendarCheck, Clock, FileSpreadsheet, Trophy, UserPlus, UserX } from "lucide-react";
import { Alert, Badge, Card, CardTitle, Meter, Page, PageHeader, Segmented, Stat, TableCard } from "@/components/ui";
import { createReportSheet, googlePickerConfig, googleSheetsConnected, type ReportTab, sheetsAccessToken } from "@/lib/google-sheets";
import { googleWorkspaceSession } from "@/lib/google-workspace-session";

const ago = (d: number) => new Date(Date.now() - d * 864e5).toISOString();
const gbp = (n: number) => `£${Math.round(n).toLocaleString("en-GB")}`;
const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const mins = (m: number | null) => (m === null ? "n/a" : m < 60 ? `${Math.round(m)} min` : m < 1440 ? `${(m / 60).toFixed(1)} h` : `${(m / 1440).toFixed(1)} days`);
const Bar = ({ v, max }: { v: number; max: number }) => <Meter value={v} max={max} />;

export default async function Reports({ searchParams }: { searchParams: Promise<{ days?: string; sheets?: string }> }) {
  const { ws } = await requireWorkspace();
  const params = await searchParams;
  const days = Math.min(365, Math.max(7, Math.trunc(Number(params.days) || 30)));
  const db = await supabaseServer();
  const since = ago(days);
  const reports = await Promise.all([
    db.from("contacts").select("id,source,tags,created_at").eq("workspace_id", ws.id).gte("created_at", ago(days * 2)).limit(20000),
    db.from("opportunities").select("id,value,status,stage_id,created_at,closed_at,contact_id,lost_reason").eq("workspace_id", ws.id).limit(10000),
    db.from("stages").select("id,name,position").eq("workspace_id", ws.id).order("position"),
    db.from("bookings").select("id,contact_id,status,start_time,created_at").eq("workspace_id", ws.id).gte("created_at", ago(90)).limit(10000),
    db.from("messages").select("contact_id,created_at").eq("workspace_id", ws.id).eq("direction", "out").neq("status", "failed").gte("created_at", ago(days * 2)).order("created_at").limit(40000),
    db.from("contacts").select("id,source,utm_source,utm_medium,fbclid,gclid").eq("workspace_id", ws.id).limit(20000),
    db.from("invoices").select("contact_id,amount_gbp").eq("workspace_id", ws.id).eq("kind", "invoice").eq("status", "paid").gte("paid_at", since).limit(10000),
  ]);
  const [{ data: contactsBoth }, { data: opps }, { data: stages }, { data: bookings }, { data: firstOut }, { data: allContacts }, { data: paidInv }] = reports;

  // Per-person performance: contacts owned, open tasks, and deals on the contacts they own.
  const [{ data: members }, { data: owned }, { data: openTasks }] = await Promise.all([
    supabaseAdmin().from("workspace_members").select("user_id").eq("workspace_id", ws.id),
    db.from("contacts").select("id,owner_id,created_at").eq("workspace_id", ws.id).not("owner_id", "is", null).limit(20000),
    db.from("tasks").select("assigned_to,due_at").eq("workspace_id", ws.id).eq("done", false).not("assigned_to", "is", null).limit(20000),
  ]);
  const userList = (members ?? []).length ? (await supabaseAdmin().auth.admin.listUsers({ page: 1, perPage: 1000 })).data.users : [];
  const nameOf = (id: string) => userList.find((u) => u.id === id)?.email ?? "Unknown user";
  const ownerOf = new Map((owned ?? []).map((c) => [c.id, c.owner_id as string]));
  const team = (members ?? []).map((m) => {
    const id = m.user_id as string;
    const mine = (owned ?? []).filter((c) => c.owner_id === id);
    const deals = (opps ?? []).filter((o) => ownerOf.get(o.contact_id) === id);
    const wonNow = deals.filter((o) => o.status === "won" && o.closed_at && o.closed_at >= since);
    const tasks = (openTasks ?? []).filter((t) => t.assigned_to === id);
    return {
      id, contacts: mine.length, newLeads: mine.filter((c) => c.created_at >= since).length,
      openTasks: tasks.length, overdue: tasks.filter((t) => t.due_at && t.due_at < new Date().toISOString()).length,
      openValue: deals.filter((o) => o.status === "open").reduce((a, o) => a + Number(o.value || 0), 0),
      won: wonNow.length, wonValue: wonNow.reduce((a, o) => a + Number(o.value || 0), 0),
    };
  }).sort((a, b) => b.wonValue - a.wonValue || b.contacts - a.contacts);

  const contacts = (contactsBoth ?? []).filter((c) => c.created_at >= since);
  const prevContacts = (contactsBoth ?? []).filter((c) => c.created_at < since);

  // Lead sources
  const bookedIds = new Set((bookings ?? []).filter((b) => b.status !== "cancelled").map((b) => b.contact_id));
  const wonIds = new Set((opps ?? []).filter((o) => o.status === "won").map((o) => o.contact_id));
  const src = new Map<string, { leads: number; booked: number; won: number }>();
  for (const c of contacts ?? []) {
    const k = c.source ?? "unknown";
    const r = src.get(k) ?? { leads: 0, booked: 0, won: 0 };
    r.leads++;
    if (bookedIds.has(c.id) || (c.tags ?? []).includes("booked")) r.booked++;
    if (wonIds.has(c.id)) r.won++;
    src.set(k, r);
  }
  const sources = [...src.entries()].sort((a, b) => b[1].leads - a[1].leads);
  const maxLeads = Math.max(1, ...sources.map(([, v]) => v.leads));

  // Revenue by source (won deals closed and invoices paid in the period, credited to the contact's first-touch source)
  const label = (c: { source: string | null; utm_source: string | null; utm_medium: string | null; fbclid: string | null; gclid: string | null }) =>
    c.utm_source ? `${c.utm_source}${c.utm_medium ? " / " + c.utm_medium : ""}` : c.fbclid ? "facebook / paid" : c.gclid ? "google / paid" : c.source ?? "unknown";
  const byId = new Map((allContacts ?? []).map((c) => [c.id, label(c)]));
  const rev = new Map<string, { deals: number; won: number; paid: number }>();
  const bump = (cid: string) => { const k = byId.get(cid) ?? "unknown"; const r = rev.get(k) ?? { deals: 0, won: 0, paid: 0 }; rev.set(k, r); return r; };
  for (const o of opps ?? []) if (o.status === "won" && (o.closed_at ?? o.created_at) >= since) { const r = bump(o.contact_id); r.deals++; r.won += Number(o.value); }
  for (const i of paidInv ?? []) bump(i.contact_id).paid += Number(i.amount_gbp);
  const revenue = [...rev.entries()].map(([k, v]) => ({ k, ...v, total: v.won + v.paid })).filter((r) => r.total > 0).sort((a, b) => b.total - a.total);
  const maxRev = Math.max(1, ...revenue.map((r) => r.total));

  const reasons = new Map<string, number>();
  for (const o of opps ?? []) if (o.status === "lost" && (o.closed_at ?? o.created_at) >= since) { const k = (o.lost_reason ?? "").trim() || "No reason recorded"; reasons.set(k, (reasons.get(k) ?? 0) + 1); }
  const lostRows = [...reasons.entries()].sort((a, b) => b[1] - a[1]);
  const maxLost = Math.max(1, ...lostRows.map(([, n]) => n));

  // Speed to first reply
  const first = new Map<string, string>();
  for (const m of firstOut ?? []) if (!first.has(m.contact_id)) first.set(m.contact_id, m.created_at);
  const waits = (contacts ?? []).filter((c) => first.has(c.id)).map((c) => Math.max(0, (Date.parse(first.get(c.id)!) - Date.parse(c.created_at)) / 60000));
  const never = (contacts ?? []).length - waits.length;
  const prevWaits = prevContacts.filter((c) => first.has(c.id)).map((c) => Math.max(0, (Date.parse(first.get(c.id)!) - Date.parse(c.created_at)) / 60000));
  const prevNever = prevContacts.length - prevWaits.length;
  const delta = (cur: number | null, prev: number | null, lowerBetter = false) => {
    if (cur === null || prev === null || (prev === 0 && cur === 0)) return undefined;
    if (prev === 0) return <span className="text-muted">New this period</span>;
    const pct = Math.round(((cur - prev) / prev) * 100);
    if (pct === 0) return <span className="text-muted">No change vs previous {days} days</span>;
    const good = lowerBetter ? pct < 0 : pct > 0;
    return <span className={good ? "text-success-ink" : "text-danger-ink"}>{pct > 0 ? "▲" : "▼"} {Math.abs(pct)}% <span className="text-muted">vs previous {days} days</span></span>;
  };
  const perDay = new Map<string, number>();
  for (const c of contacts) { const k = c.created_at.slice(0, 10); perDay.set(k, (perDay.get(k) ?? 0) + 1); }
  const reportNow = new Date();
  const dates = Array.from({ length: days }, (_, i) => new Date(reportNow.getTime() - (days - 1 - i) * 864e5).toISOString().slice(0, 10));
  const series = dates.map((date) => perDay.get(date) ?? 0);
  const maxDay = Math.max(1, ...series);
  const pts = series.map((v, i) => `${(i / Math.max(1, series.length - 1)) * 600},${70 - (v / maxDay) * 60}`).join(" ");

  // Pipeline
  const open = (opps ?? []).filter((o) => o.status === "open");
  const stageRows = (stages ?? []).map((s) => ({ name: s.name, n: open.filter((o) => o.stage_id === s.id).length, v: open.filter((o) => o.stage_id === s.id).reduce((t, o) => t + Number(o.value), 0) }));
  const maxStage = Math.max(1, ...stageRows.map((s) => s.v));
  const won = (opps ?? []).filter((o) => o.status === "won"), lost = (opps ?? []).filter((o) => o.status === "lost");
  const winRate = won.length + lost.length ? Math.round((won.length / (won.length + lost.length)) * 100) : null;
  const monthly = new Map<string, number>();
  for (const o of won) { const k = (o.closed_at ?? o.created_at).slice(0, 7); monthly.set(k, (monthly.get(k) ?? 0) + Number(o.value)); }
  const months = [...monthly.entries()].sort().slice(-6);
  const maxMonth = Math.max(1, ...months.map(([, v]) => v));

  // Bookings per week + show rate
  const weeks = new Map<string, number>();
  for (const b of bookings ?? []) { const d = new Date(b.created_at); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); const k = d.toISOString().slice(5, 10); weeks.set(k, (weeks.get(k) ?? 0) + 1); }
  const wk = [...weeks.entries()].sort().slice(-8);
  const maxWk = Math.max(1, ...wk.map(([, v]) => v));
  const att = (bookings ?? []).filter((b) => b.status === "attended").length, ns = (bookings ?? []).filter((b) => b.status === "no_show").length;

  const kpis = [["New leads", String((contacts ?? []).length), UserPlus, delta(contacts.length, prevContacts.length)], ["Median time to first message", mins(median(waits)), Clock, delta(median(waits), median(prevWaits), true)], ["Never contacted", String(never), UserX, delta(never, prevNever, true)], ["Win rate", winRate === null ? "n/a" : `${winRate}%`, Trophy, undefined]] as const;

  const workspaceId = ws.id;
  const session = googlePickerConfig() ? await googleWorkspaceSession() : null;
  const exporterId = session?.ok && session.workspaceId === workspaceId ? session.userId : null;
  const connected = exporterId ? await googleSheetsConnected(workspaceId, exporterId).catch(() => false) : false;
  const exportReady = connected && reports.every(({ error }) => !error);
  const exportTitle = `${ws.name} CRM report · ${days} days · ${reportNow.toISOString().slice(0, 10)}`;
  const reportTabs: ReportTab[] = exportReady ? [
    { title: "Summary", rows: [["Metric", "Value"], ["Period starts (UTC)", since], ["Export as of (UTC)", reportNow.toISOString()],
      ["New leads", contacts.length], ["Median minutes to first message", median(waits) ?? "n/a"], ["Never contacted", never],
      ["Win rate (%)", winRate ?? "n/a"], ["Open deals", open.length], ["Open pipeline (GBP)", open.reduce((total, deal) => total + Number(deal.value), 0)],
      ["Bookings attended", att], ["Bookings marked no-show", ns]] },
    { title: "Daily leads", rows: [["Date (UTC)", "Leads"], ...dates.map((date, index) => [date, series[index]])] },
    { title: "Lead sources", rows: [["Source", "Leads", "Booked", "Won"], ...sources.map(([source, counts]) => [source, counts.leads, counts.booked, counts.won])] },
    { title: "Revenue by source", rows: [["Source", "Won deals", "Won revenue (GBP)", "Paid invoices (GBP)", "Total (GBP)"],
      ...revenue.map((row) => [row.k, row.deals, row.won, row.paid, row.total])] },
    { title: "Open pipeline", rows: [["Stage", "Open deals", "Value (GBP)"], ...stageRows.map((row) => [row.name, row.n, row.v])] },
    { title: "Won revenue by month", rows: [["Month", "Won revenue (GBP)"], ...months] },
    { title: "Lost deal reasons", rows: [["Reason", "Deals"], ...lostRows] },
    { title: "Weekly bookings", rows: [["Week starting (MM-DD)", "Bookings"], ...wk] },
  ] : [];

  async function exportReport() {
    "use server";
    const current = await googleWorkspaceSession();
    if (!current.ok) redirect(current.redirect);
    if (current.workspaceId !== workspaceId || current.userId !== exporterId || !reportTabs.length) redirect("/reports");
    let url: string;
    try {
      const token = await sheetsAccessToken(workspaceId, current.userId);
      url = await createReportSheet(token, exportTitle, reportTabs);
    } catch {
      redirect(`/reports?days=${days}&sheets=failed`);
    }
    redirect(url);
  }

  return (
    <Page>
      <PageHeader
        title="Reports"
        description={<>{ws.name}. Leads and replies for the last {days} days. See Analytics for email and WhatsApp engagement.</>}
        actions={<>
          <Segmented label="Date range" items={[30, 90, 365].map((d) => ({ href: `/reports?days=${d}`, label: `${d}d`, active: d === days }))} />
          {exportReady && <form action={exportReport}><button className="btn" type="submit"><FileSpreadsheet aria-hidden />Export to Google Sheets</button></form>}
          {exporterId && !connected && <Link href="/contacts/import/sheets" className="btn"><FileSpreadsheet aria-hidden />Connect Google Sheets</Link>}
        </>}
      />
      {params.sheets === "failed" && <Alert tone="danger">The export could not be confirmed. Check Google Drive for the report, or reconnect Google Sheets and try again.</Alert>}

      <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
        {kpis.map(([l, v, icon, hint]) => <Stat key={l} label={l} value={v} icon={icon} hint={hint} tone={l === "Never contacted" && never > 0 ? "warning" : "brand"} />)}
      </div>

      {team.length > 1 && (
        <TableCard className="mb-6">
          <div className="px-5 pb-1 pt-4"><CardTitle icon={Trophy}>Team performance</CardTitle></div>
          <table className="table"><thead><tr><th>Person</th><th className="text-right">Contacts</th><th className="text-right">New ({days}d)</th><th className="text-right">Open pipeline</th><th className="text-right">Won ({days}d)</th><th className="text-right">Open tasks</th><th className="text-right">Overdue</th></tr></thead><tbody>
            {team.map((t) => <tr key={t.id}><td className="font-medium text-ink">{nameOf(t.id)}</td><td className="tabular text-right">{t.contacts}</td><td className="tabular text-right">{t.newLeads}</td><td className="tabular text-right">{gbp(t.openValue)}</td><td className="tabular text-right">{t.won} ({gbp(t.wonValue)})</td><td className="tabular text-right">{t.openTasks}</td><td className="tabular text-right">{t.overdue ? <Badge tone="danger">{t.overdue}</Badge> : 0}</td></tr>)}
          </tbody></table>
          <p className="border-t border-line px-5 py-3 text-[13px] text-muted">Based on the owner set on each contact and the person each task is assigned to.</p>
        </TableCard>
      )}

      <Card className="mb-6">
        <CardTitle aside={<span className="tabular text-xs text-muted">Peak {maxDay} a day</span>}>New leads per day</CardTitle>
        <svg viewBox="0 0 600 76" preserveAspectRatio="none" className="h-24 w-full" role="img" aria-label={`New leads per day over the last ${days} days`}>
          <polyline points={`0,72 ${pts} 600,72`} fill="var(--brand-soft)" stroke="none" opacity="0.7" />
          <polyline points={pts} fill="none" stroke="var(--brand)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
        </svg>
        <div className="mt-1 flex justify-between text-[11px] text-muted"><span>{days} days ago</span><span>Today</span></div>
      </Card>

      <TableCard className="mb-6">
        <div className="px-5 pb-1 pt-4"><CardTitle>Lead sources</CardTitle></div>
        <table className="table"><thead><tr><th>Source</th><th className="w-2/5">Leads</th><th>Booked</th><th className="num">Won</th></tr></thead><tbody>
          {sources.map(([k, v]) => <tr key={k}><td className="font-medium text-ink">{k}</td><td><div className="flex items-center gap-3"><Bar v={v.leads} max={maxLeads} /><span className="tabular w-8 shrink-0 text-right font-medium text-ink">{v.leads}</span></div></td><td className="tabular">{v.booked} <span className="text-muted">({v.leads ? Math.round((v.booked / v.leads) * 100) : 0}%)</span></td><td className="num">{v.won}</td></tr>)}
          {!sources.length && <tr><td colSpan={4} className="!py-8 text-center text-muted">No leads in this period.</td></tr>}
        </tbody></table>
      </TableCard>

      <TableCard className="mb-6">
        <div className="px-5 pb-1 pt-4"><CardTitle icon={PoundSterling}>Revenue by source</CardTitle></div>
        <table className="table"><thead><tr><th>Source</th><th className="w-2/5">Revenue</th><th>Won deals</th><th className="num">Paid invoices</th></tr></thead><tbody>
          {revenue.map((r) => <tr key={r.k}><td className="font-medium text-ink">{r.k}</td><td><div className="flex items-center gap-3"><Bar v={r.total} max={maxRev} /><span className="tabular w-20 shrink-0 text-right font-medium text-ink">{gbp(r.total)}</span></div></td><td className="tabular">{r.deals} <span className="text-muted">({gbp(r.won)})</span></td><td className="num">{gbp(r.paid)}</td></tr>)}
          {!revenue.length && <tr><td colSpan={4} className="!py-8 text-center text-muted">No won deals or paid invoices in this period. Add UTM tags to your ad links to see which campaign earned what.</td></tr>}
        </tbody></table>
      </TableCard>

      <div className="grid items-start gap-6 md:grid-cols-2">
        <Card>
          <CardTitle aside={<Badge tone="outline">{open.length} open</Badge>}>Open pipeline by stage</CardTitle>
          <table className="w-full text-left text-[13px]"><tbody>
            {stageRows.map((s) => <tr key={s.name} className="border-b border-line"><td className="py-2 pr-3 text-ink-2">{s.name}</td><td className="w-1/3"><Bar v={s.v} max={maxStage} /></td><td className="tabular px-3 text-right text-muted">{s.n}</td><td className="tabular text-right font-medium text-ink">{gbp(s.v)}</td></tr>)}
            <tr className="font-semibold text-ink"><td className="pt-2.5" colSpan={2}>Total open</td><td className="tabular px-3 pt-2.5 text-right">{open.length}</td><td className="tabular pt-2.5 text-right">{gbp(open.reduce((t, o) => t + Number(o.value), 0))}</td></tr>
          </tbody></table>
        </Card>
        <Card>
          <CardTitle>Won revenue by month</CardTitle>
          <table className="w-full text-left text-[13px]"><tbody>
            {months.map(([m, v]) => <tr key={m} className="border-b border-line last:border-0"><td className="tabular py-2 pr-3 text-ink-2">{m}</td><td className="w-1/2"><Bar v={v} max={maxMonth} /></td><td className="tabular pl-3 text-right font-medium text-ink">{gbp(v)}</td></tr>)}
            {!months.length && <tr><td className="py-4 text-muted">No won deals yet. Move an opportunity to Won to see revenue.</td></tr>}
          </tbody></table>
        </Card>
        <Card>
          <CardTitle icon={UserX}>Why deals were lost</CardTitle>
          <table className="w-full text-left text-[13px]"><tbody>
            {lostRows.map(([r, n]) => <tr key={r} className="border-b border-line last:border-0"><td className="py-2 pr-3 text-ink-2">{r}</td><td className="w-1/2"><Bar v={n} max={maxLost} /></td><td className="tabular pl-3 text-right font-medium text-ink">{n}</td></tr>)}
            {!lostRows.length && <tr><td className="py-4 text-muted">No lost deals in this period. Add a reason on lost cards in the Pipeline.</td></tr>}
          </tbody></table>
        </Card>
        <Card>
          <CardTitle icon={CalendarCheck}>Bookings per week (week starting)</CardTitle>
          <table className="w-full text-left text-[13px]"><tbody>
            {wk.map(([w, n]) => <tr key={w} className="border-b border-line last:border-0"><td className="tabular py-2 pr-3 text-ink-2">{w}</td><td className="w-1/2"><Bar v={n} max={maxWk} /></td><td className="tabular pl-3 text-right font-medium text-ink">{n}</td></tr>)}
            {!wk.length && <tr><td className="py-4 text-muted">No bookings yet. Connect the Cal.com webhook in Settings.</td></tr>}
          </tbody></table>
          <p className="mt-3 border-t border-line pt-3 text-[13px] text-muted">Attended {att}, no-show {ns}{att + ns ? `, show rate ${Math.round((att / (att + ns)) * 100)}%` : ""}. Mark outcomes on each contact.</p>
        </Card>
      </div>
    </Page>
  );
}
