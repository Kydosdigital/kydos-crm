import {randomUUID} from "node:crypto";
import {supabaseAdmin} from "@/lib/supabase/admin";
import {createCampaignSeries,controlCampaignSeries} from "../../actions";
import {Card,CardTitle,Field,Alert,StatusBadge} from "@/components/ui";
type Source={id:string;subject:string|null;wa_template:string|null;channel:string;source_tag:string|null};
export default async function RecurringCampaigns({workspace,sources}:{workspace:string;sources:Source[]}){
 const db=supabaseAdmin();const {data:series,error}=await db.from("marketing_campaign_series").select("*").eq("workspace_id",workspace).order("created_at",{ascending:false}).limit(20);
 const children=series?.length?await db.from("marketing_campaign_drafts").select("id,series_id,series_position,due_at,status,subject,body,wa_template,wa_lang,source_tag,list_id").eq("workspace_id",workspace).in("series_id",series.map(s=>s.id)).order("series_position"):{data:[],error:null};
 return <Card><CardTitle>Recurring campaigns</CardTitle>
 <p className="text-xs text-muted">Create 2 to 12 separate scheduled occurrences from an existing email or WhatsApp draft. Review, approve and explicitly release the whole finite series. Consent and eligibility are checked at each dispatch.</p>
 <form action={createCampaignSeries} className="grid gap-2 mt-3"><input type="hidden" name="key" value={randomUUID()}/>
 <Field label="Source campaign"><select name="source" required className="select"><option value="">Choose campaign</option>{sources.map(s=><option key={s.id} value={s.id}>{s.subject??s.wa_template} · {s.channel} · {s.source_tag??"Smart list"}</option>)}</select></Field>
 <Field label="First occurrence (UK time)"><input name="first" type="datetime-local" className="input" required/></Field>
 <Field label="Repeat"><select name="cadence" className="select"><option value="weekly">Weekly</option><option value="fortnightly">Fortnightly</option><option value="monthly">Monthly</option></select></Field><Field label="Occurrences"><input name="count" type="number" min={2} max={12} defaultValue={4} required className="input"/></Field><button disabled={!sources.length} className="btn btn-secondary">Create series draft</button></form>
 {(error||children.error)&&<Alert tone="danger">Series or occurrence details unavailable.</Alert>}
 {(series??[]).map(s=>{const occurrences=(children.data??[]).filter(c=>c.series_id===s.id);return <div key={s.id} className="border-t border-line mt-3 pt-3 text-sm"><div className="flex justify-between"><b>{occurrences[0]?.subject??occurrences[0]?.wa_template??"Campaign series"}</b><StatusBadge status={s.status}/></div>
 <p className="text-xs text-muted">{s.channel} · {s.cadence} · {s.occurrences} occurrences</p>
 <p className="text-xs text-muted">Audience: {occurrences[0]?.source_tag??"Saved smart list"}</p><details><summary>Review message and scheduled dates</summary><p className="whitespace-pre-wrap break-words my-2">{occurrences[0]?.body}</p>{occurrences[0]?.wa_template&&<p>{occurrences[0].wa_template} ({occurrences[0].wa_lang})</p>}{occurrences.map(c=><p key={c.id} className="text-xs">{c.series_position}. {new Date(c.due_at).toLocaleString("en-GB",{timeZone:"Europe/London"})} · {c.status}</p>)}</details>
 {occurrences.length===s.occurrences&&["draft","approved","released"].includes(s.status)&&<form action={controlCampaignSeries} className="flex flex-wrap gap-2 mt-2"><input type="hidden" name="id" value={s.id}/>
 {s.status==="draft"&&<button name="action" value="approve" className="btn btn-secondary btn-sm">Approve all occurrences</button>}
 {s.status==="approved"&&<><label className="check-row"><input name="release_confirm" type="checkbox" className="checkbox" required/>Authorise all {s.occurrences} scheduled live campaigns.</label><button name="action" value="release" className="btn btn-primary btn-sm">Release series</button></>}
 {s.status==="released"?<button name="action" value="cancel_remaining" className="btn btn-danger btn-sm">Cancel remaining series</button>:<button name="action" value="cancel" formNoValidate className="btn btn-danger btn-sm">Cancel series</button>}</form>}
 </div>})}
 </Card>;
}
