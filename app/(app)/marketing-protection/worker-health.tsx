import {supabaseAdmin} from "@/lib/supabase/admin";
import {emailPilotConfigured,emailPilotEnabled} from "@/lib/emailCampaignPilot";
import {whatsappQueueConfigured,whatsappQueueEnabled} from "@/lib/whatsappCampaignQueue";
import {Alert,Card,CardTitle} from "@/components/ui";
type Worker={worker:string;started_at:string;finished_at:string;result:string;last_ok_at:string|null};
type Summary={as_of:string;reply_pending:number;reply_retrying:number;reply_oldest:string|null;engagement_pending:number;engagement_retrying:number;engagement_oldest:string|null;workflow_due:number;email_queued:number;email_unknown:number;whatsapp_queued:number;whatsapp_unknown:number;workers:Worker[]};
function when(value:string|null|undefined){return value?new Date(value).toLocaleString("en-GB",{timeZone:"Europe/London"}):"Not observed";}
export default async function WorkerHealth({workspace}:{workspace:string}){
 const {data,error}=await supabaseAdmin().rpc("marketing_health_summary",{p_workspace:workspace});
 if(error||!data)return <Card><CardTitle>Marketing operations</CardTitle><Alert tone="danger">Worker and backlog status unavailable. Verify the database and scheduler before sending campaigns.</Alert></Card>;
 const h=data as Summary;
 const workers=[{id:"automations",label:"Workflow and event scheduler",configured:true,enabled:true},{id:"email_campaign",label:"Email campaign queue",configured:emailPilotConfigured(workspace),enabled:emailPilotEnabled(workspace)},{id:"whatsapp_campaign",label:"WhatsApp campaign queue",configured:whatsappQueueConfigured(workspace),enabled:whatsappQueueEnabled(workspace)}];
 return <Card><CardTitle>Marketing operations</CardTitle><p className="text-sm text-muted">Scheduler signals are shared infrastructure status, not confirmation of message delivery. Backlog counts are for this workspace only.</p>
 <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">{[
 ["Due workflow steps",h.workflow_due],["WhatsApp replies waiting",h.reply_pending],["Email signals waiting",h.engagement_pending],["Queued email recipients",h.email_queued],["Queued WhatsApp recipients",h.whatsapp_queued],["Unconfirmed email / WhatsApp",h.email_unknown+h.whatsapp_unknown]
 ].map(([label,value])=><div key={String(label)} className="well p-3"><p className="text-xs text-muted">{label}</p><p className="text-xl font-semibold">{value}</p></div>)}</div>
 {(h.reply_retrying>0||h.engagement_retrying>0)&&<Alert tone="warning">Retrying {h.reply_retrying} reply and {h.engagement_retrying} email events. Check workflow settings before replacing them.</Alert>}
 <p className="text-xs text-muted mt-2">Oldest pending reply: {when(h.reply_oldest)}. Oldest pending email signal: {when(h.engagement_oldest)}.</p>
 {workers.map(w=>{const receipt=h.workers.find(x=>x.worker===w.id);const stale=!receipt||Date.parse(h.as_of)-Date.parse(receipt.finished_at)>10*60*1000;return <div key={w.id} className="border-t border-line py-3"><div className="flex justify-between gap-2"><b className="text-sm">{w.label}</b><span className="text-xs font-medium">{!w.configured?"Not configured":!w.enabled?"Paused":stale?"Not recently verified":receipt?.result==="ok"?"Recent successful sweep":receipt?.result==="paused"?"Worker paused":receipt?.result==="degraded"?"Needs attention":"Sweep failed"}</span></div>{w.configured&&<p className="text-xs text-muted">Last result: {when(receipt?.finished_at)} · Last successful sweep: {when(receipt?.last_ok_at)}</p>}</div>})}
 </Card>;
}
