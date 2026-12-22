import Link from "next/link";
import { CalendarDays, CheckSquare, UserRoundPlus, type LucideIcon } from "lucide-react";
import { Alert, Card, Page, PageHeader } from "@/components/ui";

export type QueueItem = { key: string; kind: "task" | "lead" | "post"; title: string; detail: string; when: string; late: boolean; href: string };
export type MorningView = {
  workspace: string;
  errors: boolean;
  capped: boolean;
  overdue: QueueItem[];
  today: QueueItem[];
  leads: QueueItem[];
  posts: QueueItem[];
  invoices: { key: string; number: string; amount: string }[];
  invoiceCount: string;
  figures: { label: string; value: string; attention: boolean }[];
};

const ICONS: Record<QueueItem["kind"], LucideIcon> = { task: CheckSquare, lead: UserRoundPlus, post: CalendarDays };

/** Presentation only: the page does the queries and decides what goes in each list. */
export function MorningQueue({ view }: { view: MorningView }) {
  const groups = [
    { title: "Overdue", items: view.overdue },
    { title: "New leads to contact", items: view.leads },
    { title: "Tasks due today", items: view.today },
    { title: "Content awaiting action", items: view.posts },
  ].filter((g) => g.items.length);

  return (
    <Page>
      <PageHeader title="Morning actions"
        description={"What needs attention in " + view.workspace + ". Today uses Europe/London dates. Leads and missed calls cover the last seven days."}
        actions={<Link href="/reports" className="btn btn-secondary">Open reports</Link>} />
      {view.errors && <Alert tone="danger">One or more data sources could not be read. Figures marked unavailable must not be treated as zero.</Alert>}
      {view.capped && <Alert tone="warning">Some data sources exceed the display limit. Lists may be incomplete. Open the relevant module to review all records.</Alert>}

      <dl className="card mb-5 grid grid-cols-2 gap-px overflow-hidden bg-line sm:grid-cols-3 xl:grid-cols-6">
        {view.figures.map((f) => (
          <div key={f.label} className="flex flex-col justify-between gap-1 bg-surface px-4 py-3">
            <dt className="text-[12px] leading-snug text-muted">{f.label}</dt>
            <dd className={"tabular text-[22px] font-semibold leading-none " + (f.attention ? "text-danger-ink" : "text-ink")}>{f.value}</dd>
          </div>
        ))}
      </dl>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <Card pad={false} className="overflow-hidden">
          {groups.map((g) => (
            <section key={g.title} aria-label={g.title}>
              <h2 className="border-b border-line bg-sunken px-4 py-2 text-[13px] font-semibold text-ink">{g.title} <span className="font-normal text-muted">{g.items.length}</span></h2>
              <ul>
                {g.items.map((item) => {
                  const Icon = ICONS[item.kind];
                  return (
                    <li key={item.key} className="border-b border-line last:border-0">
                      <Link href={item.href} className="flex items-center gap-3 px-4 py-2.5 hover:bg-sunken">
                        <span className={"flex h-8 w-8 shrink-0 items-center justify-center rounded-control " + (item.late ? "bg-danger-bg text-danger-ink" : "bg-subtle text-muted")}><Icon className="h-4 w-4" aria-hidden /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[13px] font-semibold text-ink">{item.title}</span>
                          <span className="block truncate text-[12px] text-muted">{item.detail}</span>
                        </span>
                        {item.when && <span className={"shrink-0 text-[12px] " + (item.late ? "font-semibold text-danger-ink" : "text-muted")}>{item.late ? "Overdue, " : ""}{item.when}</span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {!groups.length && <p className="px-4 py-10 text-center text-[13px] text-muted">{view.errors ? "Some lists could not be loaded." : "Nothing is waiting: no overdue or due tasks, unanswered leads or posts to approve."}</p>}
        </Card>

        <Card>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink">Sent invoices awaiting payment</h2>
            <Link href="/invoices" className="link text-xs">Invoices</Link>
          </div>
          <p className="mb-3 text-xs text-muted">{view.invoiceCount} sent invoice(s). Only the first eight matching records are shown.</p>
          {view.invoices.map((i) => (
            <div key={i.key} className="flex items-center justify-between gap-3 border-b border-line py-2 text-[13px] last:border-0">
              <span className="font-medium text-ink">{i.number}</span>
              <span className="tabular text-ink-2">{i.amount}</span>
            </div>
          ))}
          {!view.invoices.length && <p className="text-[13px] text-muted">No sent invoices awaiting payment.</p>}
        </Card>
      </div>
      <p className="mt-5 text-xs text-muted">Lists show up to eight items each. This snapshot does not replace reports, and CRM message records do not guarantee provider delivery.</p>
    </Page>
  );
}
