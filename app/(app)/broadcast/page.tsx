import RecurringCampaigns from "./recurring-campaigns";
import { currentRole, requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { cancelScheduled, sendBroadcast, cancelQueuedEmailCampaign, transitionMarketingCampaign,releaseMarketingCampaign,testMarketingCampaign,cancelQueuedWhatsAppCampaign,setCampaignPaused } from "../../actions";
import {whatsappQueueConfigured,whatsappQueueEnabled,listWhatsAppQueue,previewWhatsAppQueueList,type WhatsAppQueueSummary} from "@/lib/whatsappCampaignQueue";
import { randomUUID } from "crypto";
import { emailPilotConfigured, emailPilotEnabled, listEmailPilot, previewEmailPilotList, type PilotSummary } from "@/lib/emailCampaignPilot";
import { Clock, Send, Users } from "lucide-react";
import { Alert, Card, CardTitle, ChannelIcon, Field, Page, PageHeader, Section, StatusBadge } from "@/components/ui";

export default async function Broadcast({ searchParams }: { searchParams: Promise<{ tag?: string; list?: string; error?: string; done?: string; of?: string; scheduled?: string; queued?: string; draft_saved?:string; test_accepted?:string; channel?: string }> }) {
  const { tag, list, error, done, of, scheduled, queued,draft_saved,test_accepted, channel: ch } = await searchParams;
  const channel = (ch === "sms" || ch === "whatsapp" ? ch : "email") as "email" | "sms" | "whatsapp";
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const role=await currentRole(ws.id);const admin=role==="owner"||role==="admin";
  const {data:drafts,error:draftError}=await supabaseAdmin().from("marketing_campaign_drafts").select("*").eq("workspace_id",ws.id).order("created_at",{ascending:false}).limit(30);
  const testContacts=admin?await supabaseAdmin().from("contacts").select("id,first_name,last_name,email,phone").eq("workspace_id",ws.id).eq("marketing_test_contact",true).eq("marketing_suppressed",false).order("id").limit(100):null;
  const testHistory=admin?await supabaseAdmin().from("marketing_campaign_tests").select("id,draft_id,contact_id,channel,status,created_at").eq("workspace_id",ws.id).order("created_at",{ascending:false}).limit(30):null;
  let count: number | null = null;
  let listName: string | null = null;
  if (list) {
    const { data: l } = await db.from("smart_lists").select("name").eq("id", list).eq("workspace_id", ws.id).maybeSingle();
    listName = l?.name ?? null;
  }
  const pilotConfigured=emailPilotConfigured(ws.id);
  const pilot=channel==="email" && emailPilotEnabled(ws.id);
  const waConfigured=whatsappQueueConfigured(ws.id),waQueued=channel==="whatsapp"&&whatsappQueueEnabled(ws.id);
  let waRows:WhatsAppQueueSummary[]=[],waError=false;
  if(waConfigured){try{waRows=await listWhatsAppQueue(ws.id);}catch{waError=true;}}
  let countError=false;
  if (list || tag) { try { count = pilot && list ? await previewEmailPilotList(ws.id,list) : waQueued && list ? await previewWhatsAppQueueList(ws.id,list) : (await (await import("@/lib/campaign")).audience(ws.id,{tag,listId:list},channel)).total; } catch { countError=true; } }
  let pilotRows: PilotSummary[]=[];
  let pilotError=false;
  if (pilotConfigured) { try { pilotRows=await listEmailPilot(ws.id); } catch { pilotError=true; } }
  const CAPS = { email: 90, sms: 100, whatsapp: 100 };
  const { data: queue } = await db.from("scheduled_sends").select("*").eq("workspace_id", ws.id).order("send_at", { ascending: false }).limit(10);
  return (
    <Page>
      <PageHeader title="Bulk campaigns" description="Create an email, SMS or WhatsApp campaign draft, approve its content, then explicitly release it. Protected contacts are excluded. Pause stops new claims; provider requests already in progress cannot be recalled." />
      {test_accepted&&<Alert tone="success">Provider accepted the single test message. No campaign was released.</Alert>}
      {(testContacts?.error||testHistory?.error)&&<Alert tone="warning">Test sending or history unavailable.</Alert>}
      {draft_saved&&<Alert tone="success">Draft saved. Nothing has been queued or sent.</Alert>}
      {draftError&&<Alert tone="danger">Campaign drafts could not be loaded.</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}
      {scheduled && <Alert tone="success">Scheduled. It will send automatically.</Alert>}
      {queued && <Alert tone="success">Campaign queued. No recipient is marked sent until a provider receipt is recorded.</Alert>}
      {done && <Alert tone={done===of?"success":"warning"}>Provider accepted {done}{of ? ` of ${of}` : ""} contacts. {done!==of && "Review failed or uncertain outcomes before sending again."}</Alert>}
      {pilotConfigured && !emailPilotEnabled(ws.id) && <Alert tone="warning">Email dispatch is paused for this workspace. You can still cancel queued campaigns.</Alert>}
      {waConfigured&&!whatsappQueueEnabled(ws.id)&&<Alert tone="warning">WhatsApp campaign dispatch is paused.</Alert>}
      {waError&&<Alert tone="danger">WhatsApp queue status unavailable.</Alert>}
      {pilotError && <Alert tone="danger">Campaign queue status unavailable. Check before submitting a replacement.</Alert>}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_360px] items-start gap-6">
        <div className="flex flex-col gap-4">
          <Card>
            <CardTitle icon={Users}>1. Audience</CardTitle>
            <form className="flex flex-wrap items-end gap-2">
              <Field label="Channel" className="w-40"><select name="channel" defaultValue={channel} className="select"><option value="email">Email</option><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option></select></Field>
              {list ? <input type="hidden" name="list" value={list} /> : <Field label="Tag" className="flex-1"><input name="tag" defaultValue={tag} placeholder="Tag to message" className="input" /></Field>}
              <button className="btn btn-secondary">Check recipients</button>
            </form>
            {countError && <Alert tone="warning">The audience could not be fully evaluated. Use a tag or a smaller supported smart list. Check filter validity and the audience size.</Alert>}
            {count !== null && <p className="alert alert-info mt-4"><Users aria-hidden /><span><b className="font-semibold">{count} contacts</b> {(pilot || waQueued) && list ? "match the smart-list filter before consent and address exclusions." : `match basic ${channel} eligibility (opted-out and missing ${channel === "email" ? "emails" : "numbers"} excluded).`} {pilot ? " The queued email pilot snapshots the audience at the due time, up to 10,000 contacts, and records exclusions. Smart-list edits or deletion invalidate the queued audience." : waQueued ? " The durable WhatsApp queue snapshots up to 10,000 recipients at the due time and records exclusions." : ` The legacy limit is ${CAPS[channel]}; larger audiences are blocked, not truncated.`}{channel === "sms" && " SMS costs about 4p per message part."}{channel === "whatsapp" && " WhatsApp marketing templates are charged by Meta per message."}</span></p>}
          </Card>
          <Card>
            <CardTitle icon={Send} aside={<ChannelIcon channel={channel} label />}>2. Message</CardTitle>
            <form action={sendBroadcast} className="flex flex-col gap-3">
              <input type="hidden" name="channel" value={channel} />
              <input type="hidden" name="request_key" value={randomUUID()} />
              {list ? <><input type="hidden" name="list" value={list} /><p className="text-[13px] text-ink-2">Sending to smart list: <b className="font-semibold text-ink">{listName}</b></p></> : <Field label="Tag"><input name="tag" defaultValue={tag} placeholder="Tag" required className="input" /></Field>}
              {channel === "email" && <Field label="Subject"><input name="subject" placeholder="Subject" required className="input" /></Field>}
              {channel === "whatsapp" && <div className="flex flex-wrap gap-3"><Field label="Template" className="flex-1"><input name="wa_template" placeholder="Approved template name, e.g. lead_followup" required className="input" /></Field><Field label="Language" className="w-28"><input name="wa_lang" defaultValue="en_GB" className="input" /></Field></div>}
              <Field label={channel === "whatsapp" ? "Template variables" : "Message"}>
                <textarea name="body" rows={channel === "email" ? 8 : 4} placeholder={channel === "whatsapp" ? "Template variables, one per line, filling {{1}}, {{2}} in order. You can use {{first_name}}." : channel === "sms" ? "Message (keep it short). You can use {{first_name}}. 'Reply STOP to opt out' is added for you." : "Message. You can use {{first_name}}."} required={channel !== "whatsapp"} className="textarea" />
              </Field>
              <label className="check-row"><input type="checkbox" name="confirm" className="checkbox" />These contacts have opted in to marketing by {channel === "email" ? "email" : channel === "sms" ? "text" : "WhatsApp"} (PECR)</label>
              <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line pt-4">
                <label className="block"><span className="label">Requested schedule (UK time, leave empty for release time)</span><input type="datetime-local" name="send_at" className="input !w-60" /></label>
                <button className="btn btn-primary"><Send aria-hidden />Save draft</button>
              </div>
            </form>
          </Card>
        </div>
        <div className="flex flex-col gap-4">
        {admin&&<RecurringCampaigns workspace={ws.id} sources={(drafts??[]).filter(d=>!d.series_id&&d.status!=="cancelled"&&["email","whatsapp"].includes(d.channel))}/>}
        <Section title="Campaign drafts and approvals">
          {(drafts??[]).length===0&&<div className="well px-4 py-5 text-sm text-muted">No campaign drafts.</div>}
          {(drafts??[]).map(d=><div key={d.id} className="card p-4 text-sm">
            <div className="flex justify-between gap-2"><b>{d.subject??d.wa_template??"SMS campaign"}</b><StatusBadge status={d.status}/></div>
            <p className="text-xs text-muted mt-1">{d.channel} · {d.source_tag??"Smart list"} · {d.due_at?new Date(d.due_at).toLocaleString("en-GB",{timeZone:"Europe/London"}):"On release"}</p>
            <details className="mt-2"><summary className="font-medium">Review content</summary><p className="whitespace-pre-wrap break-words mt-2">{d.body}</p>{d.wa_template&&<p>Template: {d.wa_template} ({d.wa_lang})</p>}</details>
            {admin&&["draft","approved"].includes(d.status)&&["email","whatsapp"].includes(d.channel)&&<details className="mt-3 border-t border-line pt-2"><summary className="font-medium">Send to a test contact</summary>
              {!(testContacts?.data??[]).some(c=>d.channel==="email"?c.email:c.phone)?<p className="text-xs text-muted mt-2">Mark your own contact as a test identity in its marketing protection settings first.</p>:<form action={testMarketingCampaign} className="grid gap-2 mt-2"><input type="hidden" name="id" value={d.id}/><input type="hidden" name="test_key" value={randomUUID()}/><Field label="Test recipient"><select name="test_contact" required className="select"><option value="">Choose your test contact</option>{(testContacts?.data??[]).filter(c=>d.channel==="email"?c.email:c.phone).map(c=><option key={c.id} value={c.id}>{[c.first_name,c.last_name].filter(Boolean).join(" ")} · {d.channel==="email"?c.email:c.phone}</option>)}</select></Field><label className="check-row"><input type="checkbox" name="test_confirm" required className="checkbox"/>Send one real test message to this identity only.</label><button className="btn btn-secondary btn-sm">Send test</button></form>}
              {(testHistory?.data??[]).filter(t=>t.draft_id===d.id).slice(0,3).map(t=><p key={t.id} className="text-xs text-muted mt-2">{new Date(t.created_at).toLocaleString("en-GB",{timeZone:"Europe/London"})} · {t.status==="claimed"?"Outcome unconfirmed":t.status==="accepted"?"Provider accepted":"Not confirmed; review before retrying"}</p>)}
            </details>}
            {admin&&!d.series_id&&d.status==="draft"&&<form action={transitionMarketingCampaign} className="mt-3 flex gap-2"><input type="hidden" name="id" value={d.id}/><button name="action" value="approve" className="btn btn-secondary btn-sm">Approve draft</button><button name="action" value="cancel" className="btn btn-danger btn-sm">Cancel draft</button></form>}
            {admin&&!d.series_id&&d.status==="approved"&&<><form action={releaseMarketingCampaign} className="mt-3 flex flex-col gap-2"><input type="hidden" name="id" value={d.id}/><label className="check-row"><input name="release_confirm" type="checkbox" required className="checkbox"/>I authorise real marketing dispatch for this approved audience.</label><button className="btn btn-primary btn-sm">Release to queue</button></form><form action={transitionMarketingCampaign} className="mt-2"><input type="hidden" name="id" value={d.id}/><button name="action" value="withdraw" className="btn btn-secondary btn-sm">Withdraw approval</button></form></>}
            {d.series_id&&<p className="text-xs text-muted">Series occurrence {d.series_position}. Manage approvals in the recurring campaign panel.</p>}
            {d.status==="released"&&<p className="text-xs text-muted mt-2">Released to {d.delivery_kind==="pilot"?"durable email queue":d.delivery_kind==="whatsapp_queue"?"durable WhatsApp queue":"bounded scheduled dispatch"}. See delivery status below.</p>}
          </div>)}
        </Section>
        {pilotConfigured && <Section title="Queued email campaigns">
          {pilotRows.length===0 && <div className="well px-4 py-5 text-sm text-muted">No queued email campaigns.</div>}
          {pilotRows.map(q=>{ const status=q.batch_status==="paused"?"paused":q.batch_status==="cancelled"?"cancelled":q.batch_status==="draft"?"scheduled":q.queued||q.sending?"sending":q.unknown||q.failed?"failed":"complete"; return <div key={q.id} className="card p-3.5 text-[13px]">
            <div className="flex justify-between gap-2"><b className="break-words">{q.subject}</b><StatusBadge status={status} /></div>
            <p className="text-xs text-muted">{q.source_tag} · {q.due_at ? new Date(q.due_at).toLocaleString("en-GB",{timeZone:"Europe/London"}) : "Immediate"}</p>
            <p className="mt-2 text-xs">Queued {q.queued} · In progress {q.sending} · Accepted {q.sent} · Failed {q.failed} · Unknown {q.unknown} · Excluded {q.excluded}</p>
            {q.dispatch_error && <p className="mt-2 text-xs text-danger">{q.dispatch_error}</p>}
            {admin&&(q.batch_status==="paused"||q.batch_status==="draft"||(q.batch_status==="prepared"&&(q.queued>0||q.sending>0)))&&<form action={setCampaignPaused} className="mt-2"><input type="hidden" name="id" value={q.id}/><input type="hidden" name="channel" value="email"/><button name="action" value={q.batch_status==="paused"?"resume":"pause"} className="btn btn-secondary btn-sm">{q.batch_status==="paused"?"Resume remaining recipients":"Pause campaign"}</button></form>}
            {(q.batch_status==="paused"||q.batch_status==="draft" || (q.batch_status==="prepared" && (q.queued>0 || q.sending>0))) && <form action={cancelQueuedEmailCampaign} className="mt-2"><input type="hidden" name="id" value={q.id}/><button className="btn btn-danger btn-sm">Cancel remaining recipients</button></form>}
          </div>; })}
        </Section>}
        {waConfigured&&<Section title="Queued WhatsApp campaigns">
          {waRows.length===0&&<div className="well px-4 py-5 text-sm text-muted">No queued WhatsApp campaigns.</div>}
          {waRows.map(q=><div key={q.id} className="card p-4 text-sm"><div className="flex justify-between gap-2"><b>{q.subject}</b><StatusBadge status={q.batch_status==="prepared"?(q.queued||q.sending?"sending":q.failed||q.unknown?"failed":"complete"):q.batch_status}/></div><p className="text-xs text-muted">{new Date(q.due_at).toLocaleString("en-GB",{timeZone:"Europe/London"})}</p><p className="text-xs mt-2">Queued {q.queued} · In progress {q.sending} · Accepted {q.sent} · Excluded {q.excluded} · Failed {q.failed} · Unknown {q.unknown}</p>{q.last_error&&<p className="text-xs text-danger">{q.last_error}</p>}{admin&&(q.batch_status==="paused"||q.batch_status==="pending"||(q.batch_status==="prepared"&&(q.queued>0||q.sending>0)))&&<form action={setCampaignPaused} className="mt-2"><input type="hidden" name="id" value={q.id}/><input type="hidden" name="channel" value="whatsapp"/><button name="action" value={q.batch_status==="paused"?"resume":"pause"} className="btn btn-secondary btn-sm">{q.batch_status==="paused"?"Resume remaining recipients":"Pause campaign"}</button></form>}{admin&&(q.batch_status==="paused"||q.batch_status==="pending"||(q.batch_status==="prepared"&&(q.queued>0||q.sending>0)))&&<form action={cancelQueuedWhatsAppCampaign} className="mt-2"><input type="hidden" name="id" value={q.id}/><button className="btn btn-danger btn-sm">Cancel remaining recipients</button></form>}</div>)}
        </Section>}
        <Section title="Scheduled and recent sends">
          {(queue ?? []).length === 0 && <div className="well px-4 py-8 text-center text-[13px] text-muted">Nothing sent or scheduled yet.</div>}
          {(queue ?? []).length > 0 && (
            <div className="flex flex-col gap-2">
              {(queue ?? []).map((q) => (
                <div key={q.id} className="card p-3.5 text-[13px]">
                  <div className="flex items-start justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2"><ChannelIcon channel={q.channel} size="sm" /><span className="truncate font-medium text-ink">{q.subject ?? q.wa_template ?? (q.body ?? "").slice(0, 40)}</span></span>
                    <StatusBadge status={q.status} label={<>{q.status}{q.status === "sent" ? ` (${q.sent_count})` : ""}</>} />
                  </div>
                  {q.last_error && <p className="mt-1 text-xs text-danger">{q.last_error}</p>}
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-xs text-muted">
                    <span className="flex items-center gap-1"><Clock className="h-3 w-3" aria-hidden />{new Date(q.send_at).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "short", timeStyle: "short" })} · {q.tag ?? "smart list"}{q.repeat && q.repeat !== "none" ? ` · repeats ${q.repeat}` : ""}</span>
                    {q.status === "scheduled" && <form action={cancelScheduled}><input type="hidden" name="id" value={q.id} /><button className="btn btn-danger btn-sm">Cancel</button></form>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Section>
        </div>
      </div>
    </Page>
  );
}

