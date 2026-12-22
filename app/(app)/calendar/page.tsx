import { currentRole, requireWorkspace } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { createShare, deletePost, deleteShare, savePost, setPostStatus } from "../../actions";
import { CalendarDays, ExternalLink, Link2, MessageSquareQuote, Plus } from "lucide-react";
import { Alert, Badge, Card, CardTitle, EmptyState, Field, Page, PageHeader, Section, Segmented, humanise, statusTone } from "@/components/ui";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { CopyButton } from "@/components/ui/copy-button";
import {metaSession,metaAdminSession} from "@/lib/meta-session";
import {publishingConfig} from "@/lib/meta-publish";
import { GoogleAvailability } from "./google-availability";

const STATUS: Record<string, string> = { draft: "Draft", awaiting_approval: "Awaiting client", approved: "Approved", changes_requested: "Changes requested", published: "Published" };

export default async function Calendar({ searchParams }: { searchParams: Promise<{ error?: string; view?: string; m?: string; status?: string; platform?: string; q?: string; publishing?:string }> }) {
  const { error, view, m, status, platform, q, publishing } = await searchParams;
  const { ws } = await requireWorkspace();
  const isStaff = await currentRole(ws.id) !== "client";
  const db = await supabaseServer();
  const [{ data: allPosts }, { data: shares }] = await Promise.all([
    db.from("content_posts").select("*").eq("workspace_id", ws.id).order("scheduled_at").limit(300),
    db.from("calendar_shares").select("*").eq("workspace_id", ws.id).order("created_at"),
  ]);
  const posts = (allPosts ?? []).filter(p => (!status || p.status === status) && (!platform || p.platform === platform) && (!q || (p.client + " " + p.caption).toLowerCase().includes(q.toLowerCase())));
  const {data: mediaAssets} = await db.from("ready_media_assets").select("id,name,mime_type").eq("workspace_id",ws.id).order("created_at",{ascending:false}).limit(100);
  const previews = new Map<string, {id:string;name:string;mime:string;url:string}[]>();
  if (posts?.length) {
    const {data: links} = await db.from("post_media").select("post_id,asset_id,position").eq("workspace_id",ws.id).in("post_id",posts.map(p=>p.id)).order("position");
    const ids = Array.from(new Set((links??[]).map(l=>l.asset_id)));
    if(ids.length){
      const {data: assets}=await db.from("ready_media_assets").select("id,name,mime_type,object_path").eq("workspace_id",ws.id).in("id",ids);
      const signed=await Promise.all((assets??[]).map(async a=>({id:a.id,name:a.name,mime:a.mime_type,url:(await db.storage.from("crm-media").createSignedUrl(a.object_path,300)).data?.signedUrl??""})));
      const lookup=new Map(signed.map(a=>[a.id,a]));
      for(const l of links??[]){const a=lookup.get(l.asset_id);if(a?.url)previews.set(l.post_id,[...(previews.get(l.post_id)??[]),a]);}
    }
  }
  const pilot=publishingConfig()?await metaSession():null;
  const safetyAdmin=pilot??await metaAdminSession();
  const {data:allSocialAccounts}=await db.from("social_accounts").select("id,platform,display_name,connection_status").eq("workspace_id",ws.id).in("platform",["facebook","instagram"]);
  const publishingAccounts=pilot?(allSocialAccounts??[]).filter(a=>a.connection_status==="connected"):[];
  const socialNames=new Map((allSocialAccounts??[]).map(a=>[a.id,a.display_name+" ("+a.platform+")"]));
  const {data:destinations}=posts.length?await db.from("post_destinations").select("post_id,status,account_id").eq("workspace_id",ws.id).in("post_id",posts.map(p=>p.id)):{data:[]};
  const byPost=new Map<string,{status:string;account_id:string}[]>();
  for(const d of destinations??[])byPost.set(d.post_id,[...(byPost.get(d.post_id)??[]),d]);
  const publishingNotices:Record<string,string>={queued:"Publication queued. Check each destination for the actual result.",queue_failed:"Unable to queue. Check approval, media format, scheduled time and selected accounts.",cancelled:"Queued destinations cancelled. Already-running or published requests cannot be cancelled here.",cancel_failed:"No queued destinations could be cancelled."};
  const app = process.env.NEXT_PUBLIC_APP_URL ?? "";
  const day = (d: string) => new Date(d).toLocaleDateString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short" });
  const time = (d: string) => new Date(d).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit" });
  const byDay = new Map<string, typeof posts>();
  for (const p of posts ?? []) { const k = day(p.scheduled_at); byDay.set(k, [...(byDay.get(k) ?? []), p]); }
  const isImg = (u: string | null) => !!u && /\.(png|jpe?g|gif|webp|avif)(\?|$)/i.test(u);
  // Month grid
  const now = new Date();
  const [yy, mm] = /^\d{4}-\d{2}$/.test(m ?? "") ? m!.split("-").map(Number) : [now.getFullYear(), now.getMonth() + 1];
  const first = new Date(Date.UTC(yy, mm - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const dim = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  const cells = Math.ceil((lead + dim) / 7) * 7;
  const key = (d: string) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const byKey = new Map<string, NonNullable<typeof posts>>();
  for (const p of posts ?? []) { const k = key(p.scheduled_at); byKey.set(k, [...(byKey.get(k) ?? []), p]); }
  const mk = (y: number, mo: number) => { const d = new Date(Date.UTC(y, mo - 1, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
  const monthName = first.toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });
  const todayKey = now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const chip: Record<string, string> = { draft: "bg-subtle text-ink-2", awaiting_approval: "bg-warning-bg text-warning-ink", approved: "bg-success-bg text-success-ink", changes_requested: "bg-danger-bg text-danger-ink", published: "bg-brand-soft text-brand-soft-ink" };
  const monthView = view === "month";
  return (
    <Page>
      <PageHeader actions={<Segmented label="View" items={[{ href: "/calendar", label: "List", active: !monthView }, { href: "/calendar?view=month", label: "Month", active: monthView }]} />} title="Social Planner" description={pilot?"Plan, approve and dispatch supported Facebook and Instagram posts.":"Plan content, manage client approvals and organise your social campaigns. Automatic publishing is not enabled yet."} />
      <div className="flex flex-wrap gap-3"><Link href="/media" className="btn btn-secondary">Media library</Link><a href="#new-post" className="btn btn-primary">New post</a></div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{["draft","awaiting_approval","approved","published"].map(s=><Card key={s}><p className="text-xs text-muted">{STATUS[s]}</p><p className="text-2xl font-semibold">{(allPosts ?? []).filter(p=>p.status===s).length}</p></Card>)}</div>
      <form className="flex flex-wrap gap-2"><input type="hidden" name="view" value={view??""}/><input type="hidden" name="m" value={m??""}/><input className="input" name="q" defaultValue={q} placeholder="Search client or caption" aria-label="Search posts"/><select className="select" name="status" defaultValue={status??""} aria-label="Status"><option value="">All statuses</option>{Object.entries(STATUS).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select><select className="select" name="platform" defaultValue={platform??""} aria-label="Platform"><option value="">All platforms</option>{Array.from(new Set((allPosts??[]).map(p=>p.platform))).map(p=><option key={p}>{p}</option>)}</select><button className="btn btn-secondary">Filter</button></form>
      {error && <Alert tone="danger">{error}</Alert>}
      {publishing&&publishingNotices[publishing]&&<Alert tone={publishing.endsWith("failed")?"danger":"info"}>{publishingNotices[publishing]}</Alert>}

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] items-start gap-6">
        <Section title={monthView ? monthName : "Posts"}>
          {monthView && (
            <div className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <Link href={`/calendar?view=month&m=${mk(yy, mm - 1)}`} className="btn btn-secondary btn-sm" aria-label="Previous month"><ChevronLeft aria-hidden /></Link>
                <Link href="/calendar?view=month" className="text-[13px] font-semibold text-ink hover:underline">{monthName}</Link>
                <Link href={`/calendar?view=month&m=${mk(yy, mm + 1)}`} className="btn btn-secondary btn-sm" aria-label="Next month"><ChevronRight aria-hidden /></Link>
              </div>
              <div className="grid grid-cols-7 border-b border-line bg-sunken text-center text-[11px] font-semibold uppercase tracking-wide text-muted">{["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="py-2">{d}</div>)}</div>
              <div className="grid grid-cols-7">
                {Array.from({ length: cells }, (_, i) => {
                  const dn = i - lead + 1;
                  const inMonth = dn >= 1 && dn <= dim;
                  const k = inMonth ? `${yy}-${String(mm).padStart(2, "0")}-${String(dn).padStart(2, "0")}` : "";
                  const list = (k && byKey.get(k)) || [];
                  return (
                    <div key={i} className={`min-h-[92px] border-b border-r border-line p-1.5 ${inMonth ? "" : "bg-sunken/60"}`}>
                      {inMonth && <div className={`tabular mb-1 text-xs ${k === todayKey ? "inline-flex h-5 w-5 items-center justify-center rounded-full bg-brand font-semibold text-brand-ink" : "text-muted"}`}>{dn}</div>}
                      <div className="flex flex-col gap-1">
                        {list.slice(0, 3).map((p) => <div key={p.id} title={`${p.client}: ${p.caption}`} className={`truncate rounded px-1.5 py-0.5 text-[11px] font-medium ${chip[p.status] ?? chip.draft}`}>{time(p.scheduled_at)} {p.client}</div>)}
                        {list.length > 3 && <div className="px-1 text-[11px] text-muted">+{list.length - 3} more</div>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {!monthView && byDay.size === 0 && <div className="card"><EmptyState icon={CalendarDays} title="No posts planned yet">Add the first post with the form on the right. Tick Ready for client approval to show it on the client link.</EmptyState></div>}
          {!monthView && <div className="flex flex-col gap-5">
            {[...byDay.entries()].map(([d, list]) => (
              <div key={d} className="grid grid-cols-[84px_minmax(0,1fr)] gap-3">
                <div className="pt-3 text-xs font-semibold uppercase tracking-wide text-muted">{d}</div>
                <div className="flex flex-col gap-2">
                  {(list ?? []).map((p) => (
                    <div key={p.id} className="card p-4 text-[13px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="flex flex-wrap items-center gap-2"><b className="font-semibold text-ink">{p.client}</b><Badge tone="outline">{humanise(p.platform)}</Badge><span className="tabular text-xs text-muted">{time(p.scheduled_at)}</span><Badge tone={statusTone(p.status)} dot>{STATUS[p.status]}</Badge></span>
                        {!(byPost.get(p.id)?.length)&&<span className="flex items-center gap-1">
                          <form action={setPostStatus} className="flex gap-1"><input type="hidden" name="id" value={p.id} />
                            <select name="status" defaultValue={p.status} aria-label="Status" className="select input-sm !w-auto">{Object.entries(STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select><button className="btn btn-secondary btn-sm">Set</button></form>
                          <form action={deletePost}><input type="hidden" name="id" value={p.id} /><button className="btn btn-danger btn-sm">Delete</button></form></span>}</div>
                      <div className="mt-2.5 flex gap-3">
                        {isImg(p.media_url) && /* eslint-disable-next-line @next/next/no-img-element */ <img src={p.media_url!} alt="" loading="lazy" className="h-20 w-20 shrink-0 rounded-lg border border-line object-cover" />}
                        <p className="min-w-0 whitespace-pre-wrap leading-relaxed text-ink-2">{p.caption}</p>
                      </div>
                      {(previews.get(p.id)??[]).length>0&&<div className="mt-3 flex flex-wrap gap-2">{(previews.get(p.id)??[]).map(a=><div key={a.id} className="max-w-48"><a href={a.url} target="_blank" rel="noreferrer" className="link">{a.mime.startsWith("image/")? /* eslint-disable-next-line @next/next/no-img-element */ <img src={a.url} alt={a.name} loading="lazy" className="h-24 w-24 rounded object-cover"/>:a.name}</a>{a.mime.startsWith("video/")&&<video src={a.url} controls preload="metadata" className="max-h-40 max-w-full"/>}</div>)}</div>}
              {p.client_comment && <p className="alert alert-warning mt-3 !py-2 !text-xs"><MessageSquareQuote aria-hidden /><span>Client: {p.client_comment}</span></p>}
              {!!byPost.get(p.id)?.length&&<div className="mt-3 border-t border-line pt-2 flex flex-col gap-2">{byPost.get(p.id)!.map(d=><span key={d.account_id} className="flex items-center gap-2">{socialNames.get(d.account_id)??"Publication destination"} <Badge tone={statusTone(d.status)}>{humanise(d.status)}</Badge></span>)}{safetyAdmin&&byPost.get(p.id)!.some(d=>d.status==="queued")&&<form action="/api/social/meta/queue" method="post"><input type="hidden" name="post" value={p.id}/><button name="mode" value="cancel" className="btn btn-secondary btn-sm">Cancel queued publication</button></form>}</div>}
              {pilot&&p.status==="approved"&&!byPost.get(p.id)?.length&&!!publishingAccounts?.length&&<details className="mt-3 border-t border-line pt-2"><summary className="cursor-pointer font-semibold">Choose publishing destinations</summary><form action="/api/social/meta/queue" method="post" className="flex flex-col gap-2 mt-2"><input type="hidden" name="post" value={p.id}/>{publishingAccounts.map(a=><label key={a.id} className="check-row"><input type="checkbox" name="account" value={a.id}/><span>{a.display_name} ({a.platform})</span></label>)}<p className="text-xs text-muted">Pilot: Facebook text or one JPEG/PNG; Instagram one JPEG. Approved content will be sent to the selected accounts.</p><div className="flex flex-wrap gap-2"><button name="mode" value="scheduled" className="btn btn-secondary">Queue for scheduled time</button><button name="mode" value="now" className="btn btn-primary">Publish now</button></div></form></details>}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>}
        </Section>

        <div className="flex flex-col gap-4">
          {isStaff && <GoogleAvailability workspaceId={ws.id} />}
          <Card>
            <div id="new-post"><CardTitle icon={Plus}>Add post</CardTitle></div>
            <form action={savePost} className="flex flex-col gap-3">
              <div className="grid grid-cols-2 gap-3">
                <Field label="Client"><input name="client" required placeholder="Client" className="input" /></Field>
                <Field label="Platform"><select name="platform" className="select"><option>facebook</option><option>instagram</option><option>linkedin</option><option>tiktok</option><option>x</option><option>google business</option></select></Field>
              </div>
              <Field label="Scheduled for"><input name="scheduled_at" type="datetime-local" required className="input" /></Field>
              <Field label="Caption"><textarea name="caption" required rows={4} placeholder="Caption" className="textarea" /></Field>
              <fieldset className="flex flex-col gap-2"><legend className="text-sm font-semibold">Choose from Media Library (up to 10)</legend><div className="max-h-48 overflow-auto rounded border border-line p-2">{(mediaAssets??[]).map(a=><label key={a.id} className="check-row"><input type="checkbox" name="asset_ids" value={a.id} className="checkbox"/><span>{a.name}</span></label>)}{!mediaAssets?.length&&<p className="text-xs text-muted">No uploaded media available.</p>}</div><Link href="/media" className="link">Upload or manage media</Link></fieldset>
              <Field label="Media link"><input name="media_url" placeholder="Image or video link (optional)" className="input" /></Field>
              <label className="check-row"><input type="checkbox" name="for_approval" className="checkbox" />Ready for client approval</label>
              <button className="btn btn-primary">Add post</button>
            </form>
          </Card>

          <Card>
            <CardTitle icon={Link2}>Client share links</CardTitle>
            <div className="flex flex-col gap-2">
              {(shares ?? []).map((s) => (
                <div key={s.token} className="well p-3 text-[13px]">
                  <div className="flex items-center justify-between gap-2"><b className="font-semibold text-ink">{s.client}</b>
                    <span className="flex items-center gap-0.5"><CopyButton text={`${app}/f/cal/${s.token}`} label="Copy link" /><form action={deleteShare}><input type="hidden" name="token" value={s.token} /><button className="btn btn-danger btn-sm">Revoke</button></form></span></div>
                  <a className="link mt-1 flex items-center gap-1 text-xs" target="_blank" href={`${app}/f/cal/${s.token}`}><span className="truncate">{`${app}/f/cal/${s.token}`}</span><ExternalLink className="h-3 w-3 shrink-0" aria-hidden /></a>
                </div>
              ))}
            </div>
            <form action={createShare} className="mt-3 flex gap-2"><input name="client" required placeholder="Client name, must match the posts" aria-label="Client name" className="input flex-1" /><button className="btn btn-secondary">Create link</button></form>
          </Card>
        </div>
      </div>
    </Page>
  );
}
