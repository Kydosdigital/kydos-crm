import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { MorningQueue, type MorningView, type QueueItem } from "./morning-queue";

export const dynamic = "force-dynamic";

function londonMidnight(addDays = 0) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date());
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const date = new Date(Date.UTC(part("year"), part("month") - 1, part("day") + addDays));
  const utc = new Date(date.toISOString().slice(0, 10) + "T00:00:00Z");
  const londonTime = new Date(utc.toLocaleString("en-US", { timeZone: "Europe/London" }));
  const utcTime = new Date(utc.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(utc.getTime() - (londonTime.getTime() - utcTime.getTime())).toISOString();
}

const localTime = (value: string) => new Date(value).toLocaleString("en-GB", {
  timeZone: "Europe/London", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit",
});

export default async function MorningActions() {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const todayStart = londonMidnight();
  const tomorrowStart = londonMidnight(1);
  const since = new Date(new Date().getTime() - 7 * 864e5).toISOString();

  const [leadResult, outgoingResult, taskResult, missedResult, bookingResult, postResult, invoiceResult] =
    await Promise.all([
      db.from("contacts").select("id,first_name,last_name,email,created_at", { count: "exact" })
        .eq("workspace_id", ws.id).gte("created_at", since)
        .order("created_at", { ascending: false }).limit(200),
      db.from("messages").select("contact_id,created_at", { count: "exact" })
        .eq("workspace_id", ws.id).eq("direction", "out")
        .neq("status", "queued").neq("status", "failed")
        .gte("created_at", since).order("created_at", { ascending: false }).limit(2000),
      db.from("tasks").select("id,title,due_at", { count: "exact" })
        .eq("workspace_id", ws.id).eq("done", false)
        .lt("due_at", tomorrowStart).order("due_at").limit(200),
      db.from("call_logs").select("id,from_number,status,created_at", { count: "exact" })
        .eq("workspace_id", ws.id).eq("direction", "in")
        .in("status", ["no-answer", "no_answer", "missed", "busy", "failed"])
        .gte("created_at", since).order("created_at", { ascending: false }).limit(200),
      db.from("bookings").select("id,start_time,status", { count: "exact" })
        .eq("workspace_id", ws.id).neq("status", "cancelled")
        .gte("start_time", todayStart).lt("start_time", tomorrowStart)
        .order("start_time").limit(200),
      db.from("content_posts").select("id,client,platform,scheduled_at,status", { count: "exact" })
        .eq("workspace_id", ws.id)
        .in("status", ["awaiting_approval", "changes_requested"])
        .order("scheduled_at").limit(200),
      db.from("invoices").select("id,number,amount_gbp,amount_paid,due_date", { count: "exact" })
        .eq("workspace_id", ws.id).eq("kind", "invoice").eq("status", "sent")
        .order("due_date", { ascending: true, nullsFirst: false }).limit(200),
    ]);

  const errors = [leadResult, outgoingResult, taskResult, missedResult, bookingResult, postResult, invoiceResult]
    .some((result) => !!result.error);
  const capped = (leadResult.count ?? 0) > 200 || (outgoingResult.count ?? 0) > 2000 ||
    (taskResult.count ?? 0) > 200 || (missedResult.count ?? 0) > 200 ||
    (bookingResult.count ?? 0) > 200 || (postResult.count ?? 0) > 200 || (invoiceResult.count ?? 0) > 200;
  // Count a contact as contacted if an outgoing message was sent or accepted,
  // including automated replies. Queued and failed messages do not count.
  const contacted = new Set((outgoingResult.data ?? []).map((m) => m.contact_id));
  const unanswered = (leadResult.data ?? []).filter((c) => !contacted.has(c.id));
  const tasks = taskResult.data ?? [];
  const overdue = tasks.filter((t) => t.due_at && t.due_at < todayStart).length;
  const todayTasks = tasks.filter((t) => t.due_at && t.due_at >= todayStart).length;
  const pendingPosts = postResult.data ?? [];
  const outstanding = invoiceResult.data ?? [];
  const gbp = (n: number) => "£" + n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const count = (result: { count: number | null; error: unknown }) => result.error ? "Unavailable" : String(result.count ?? 0);
  const leadCount = leadResult.error || outgoingResult.error || (leadResult.count ?? 0) > 200 || (outgoingResult.count ?? 0) > 2000
    ? "Check list" : String(unanswered.length);

  const name = (c: { first_name: string | null; last_name: string | null; email: string | null }) =>
    [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || "Unnamed contact";
  const task = (t: { id: string; title: string; due_at: string | null }, late: boolean): QueueItem => ({
    key: "task-" + t.id, kind: "task", title: t.title, detail: "Task", when: t.due_at ? localTime(t.due_at) : "No date", late, href: "/tasks",
  });

  const view: MorningView = {
    workspace: ws.name,
    errors,
    capped,
    overdue: tasks.filter((t) => t.due_at && t.due_at < todayStart).slice(0, 8).map((t) => task(t, true)),
    today: tasks.filter((t) => t.due_at && t.due_at >= todayStart).slice(0, 8).map((t) => task(t, false)),
    leads: unanswered.slice(0, 8).map((c) => ({
      key: "lead-" + c.id, kind: "lead", title: name(c), detail: "New contact, nothing sent yet", when: localTime(c.created_at), late: false, href: "/contacts/" + c.id,
    })),
    posts: pendingPosts.slice(0, 8).map((p) => ({
      key: "post-" + p.id, kind: "post", title: p.client, detail: p.platform + ", " + (p.status === "changes_requested" ? "changes requested" : "awaiting approval"), when: "", late: false, href: "/calendar",
    })),
    invoices: outstanding.slice(0, 8).map((i) => ({
      key: "invoice-" + i.id, number: i.number, amount: gbp(Number(i.amount_gbp) - Number(i.amount_paid)),
    })),
    invoiceCount: count(invoiceResult),
    figures: [
      { label: "Leads without an outgoing message (7d)", value: leadCount, attention: unanswered.length > 0 },
      { label: "Open tasks due today", value: taskResult.error ? "Unavailable" : String(todayTasks), attention: false },
      { label: "Overdue tasks", value: taskResult.error ? "Unavailable" : String(overdue), attention: overdue > 0 },
      { label: "Missed inbound calls (7d)", value: count(missedResult), attention: (missedResult.count ?? 0) > 0 },
      { label: "Appointments today", value: count(bookingResult), attention: false },
      { label: "Posts awaiting action", value: count(postResult), attention: pendingPosts.length > 0 },
    ],
  };

  return <MorningQueue view={view} />;
}
