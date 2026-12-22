import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { cancelScheduled, sendBroadcast, cancelQueuedEmailCampaign } from "../../actions";
import { randomUUID } from "crypto";
import { emailPilotConfigured, emailPilotEnabled, listEmailPilot, previewEmailPilotList, type PilotSummary } from "@/lib/emailCampaignPilot";
import { Clock, Send, Users } from "lucide-react";
import { Alert, Card, CardTitle, ChannelIcon, Field, Page, PageHeader, Section, StatusBadge } from "@/components/ui";

export default async function Broadcast({ searchParams }: { searchParams: Promise<{ tag?: string; list?: string; error?: string; done?: string; of?: string; scheduled?: string; queued?: string; channel?: string }> }) {
  const { tag, list, error, done, of, scheduled, queued, channel: ch } = await searchParams;
  const channel = (ch === "sms" || ch === "whatsapp" ? ch : "email") as "email" | "sms" | "whatsapp";
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  let count: number | null = null;
  let listName: string | null = null;
  if (list) {
    const { data: l } = await db.from("smart_lists").select("name").eq("id", list).eq("workspace_id", ws.id).maybeSingle();
    listName = l?.name ?? null;
  }
  const pilotConfigured=emailPilotConfigured(ws.id);
  const pilot=channel==="email" && emailPilotEnabled(ws.id);
  let countError=false;
  if (list || tag) { try { count = pilot && list ? await previewEmailPilotList(ws.id,list) : (await (await import("@/lib/campaign")).audience(ws.id,{tag,listId:list},channel)).total; } catch { countError=true; } }
  let pilotRows: PilotSummary[]=[];
  let pilotError=false;
  if (pilotConfigured) { try { pilotRows=await listEmailPilot(ws.id); } catch { pilotError=true; } }
  const CAPS = { email: 90, sms: 100, whatsapp: 100 };
  const { data: queue } = await db.from("scheduled_sends").select("*").eq("workspace_id", ws.id).order("send_at", { ascending: false }).limit(10);
  return (
    <Page>
      <PageHeader title="Bulk campaigns" description="Send one message to everyone with a tag or in a smart list, by email, SMS or WhatsApp. Opted-out contacts are always excluded." />
      {error && <Alert tone="danger">{error}</Alert>}
      {scheduled && <Alert tone="success">Scheduled. It will send automatically.</Alert>}
      {queued && <Alert tone="success">Campaign queued. No recipient is marked sent until a provider receipt is recorded.</Alert>}
      {done && <Alert tone={done===of?"success":"warning"}>Provider accepted {done}{of ? ` of ${of}` : ""} contacts. {done!==of && "Review failed or uncertain outcomes before sending again."}</Alert>}
      {pilotConfigured && !emailPilotEnabled(ws.id) && <Alert tone="warning">Email dispatch is paused for this workspace. You can still cancel queued campaigns.</Alert>}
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
            {countError && <Alert tone="warning">The audience could not be fully evaluated. Use a tag or a smaller supported smart list. Engagement-state filters are not yet supported for queued email.</Alert>}
            {count !== null && <p className="alert alert-info mt-4"><Users aria-hidden /><span><b className="font-semibold">{count} contacts</b> {pilot && list ? "match the smart-list filter before consent and address exclusions." : `match basic ${channel} eligibility (opted-out and missing ${channel === "email" ? "emails" : "numbers"} excluded).`} {pilot ? " The queued email pilot snapshots the audience at the due time, up to 10,000 contacts, and records exclusions. Smart-list edits or deletion invalidate the queued audience." : ` The legacy limit is ${CAPS[channel]}; larger audiences are blocked, not truncated.`}{channel === "sms" && " SMS costs about 4p per message part."}{channel === "whatsapp" && " WhatsApp marketing templates are charged by Meta per message."}</span></p>}
          </Card>
          <Card>
            <CardTitle icon={Send} aside={<ChannelIcon channel={channel} label />}>2. Message</CardTitle>
            <form action={sendBroadcast} className="flex flex-col gap-3">
              <input type="hidden" name="channel" value={channel} />
              {pilot && <input type="hidden" name="request_key" value={randomUUID()} />}
              {list ? <><input type="hidden" name="list" value={list} /><p className="text-[13px] text-ink-2">Sending to smart list: <b className="font-semibold text-ink">{listName}</b></p></> : <Field label="Tag"><input name="tag" defaultValue={tag} placeholder="Tag" required className="input" /></Field>}
              {channel === "email" && <Field label="Subject"><input name="subject" placeholder="Subject" required className="input" /></Field>}
              {channel === "whatsapp" && <div className="flex flex-wrap gap-3"><Field label="Template" className="flex-1"><input name="wa_template" placeholder="Approved template name, e.g. lead_followup" required className="input" /></Field><Field label="Language" className="w-28"><input name="wa_lang" defaultValue="en_GB" className="input" /></Field></div>}
              <Field label={channel === "whatsapp" ? "Template variables" : "Message"}>
                <textarea name="body" rows={channel === "email" ? 8 : 4} placeholder={channel === "whatsapp" ? "Template variables, one per line, filling {{1}}, {{2}} in order. You can use {{first_name}}." : channel === "sms" ? "Message (keep it short). You can use {{first_name}}. 'Reply STOP to opt out' is added for you." : "Message. You can use {{first_name}}."} required={channel !== "whatsapp"} className="textarea" />
              </Field>
              <label className="check-row"><input type="checkbox" name="confirm" className="checkbox" />These contacts have opted in to marketing by {channel === "email" ? "email" : channel === "sms" ? "text" : "WhatsApp"} (PECR)</label>
              <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line pt-4">
                <label className="block"><span className="label">Schedule for later (UK time, leave empty to send now)</span><input type="datetime-local" name="send_at" className="input !w-60" /></label>
                <label className="block"><span className="label">Repeat (needs a schedule time)</span><select name="repeat" className="select !w-44" disabled={pilot}><option value="none">Do not repeat</option><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option><option value="monthly">Monthly</option></select></label>
                <button className="btn btn-primary" disabled={(channel==="email" && pilotConfigured && !emailPilotEnabled(ws.id)) || (pilot && Boolean(list) && countError)}><Send aria-hidden />{pilot ? "Queue email" : "Send or schedule"}</button>
              </div>
            </form>
          </Card>
        </div>
        <div className="flex flex-col gap-4">
        {pilotConfigured && <Section title="Queued email campaigns">
          {pilotRows.length===0 && <div className="well px-4 py-5 text-sm text-muted">No queued email campaigns.</div>}
          {pilotRows.map(q=>{ const status=q.batch_status==="cancelled"?"cancelled":q.batch_status==="draft"?"scheduled":q.queued||q.sending?"sending":q.unknown||q.failed?"failed":"complete"; return <div key={q.id} className="card p-3.5 text-[13px]">
            <div className="flex justify-between gap-2"><b className="break-words">{q.subject}</b><StatusBadge status={status} /></div>
            <p className="text-xs text-muted">{q.source_tag} · {q.due_at ? new Date(q.due_at).toLocaleString("en-GB",{timeZone:"Europe/London"}) : "Immediate"}</p>
            <p className="mt-2 text-xs">Queued {q.queued} · In progress {q.sending} · Accepted {q.sent} · Failed {q.failed} · Unknown {q.unknown} · Excluded {q.excluded}</p>
            {q.dispatch_error && <p className="mt-2 text-xs text-danger">{q.dispatch_error}</p>}
            {(q.batch_status==="draft" || (q.batch_status==="prepared" && (q.queued>0 || q.sending>0))) && <form action={cancelQueuedEmailCampaign} className="mt-2"><input type="hidden" name="id" value={q.id}/><button className="btn btn-danger btn-sm">Cancel remaining recipients</button></form>}
          </div>; })}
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
