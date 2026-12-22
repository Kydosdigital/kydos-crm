import Link from "next/link";
import {supabaseAdmin} from "@/lib/supabase/admin";
import {Alert,CardTitle,Section,TableCard} from "@/components/ui";
type Row={kind:"workflow"|"campaign";source_id:string;title:string;step:number|null;channel:string;records:number;accepted:number;delivered:number;opened:number;clicked:number;confirmed:number;not_confirmed:number;queued:number};
type Performance={rows:Row[];total_groups:number;window_days:number};
const rate=(n:number,d:number)=>d?`${n} (${Math.round(n/d*100)}%)`:`${n}`;
export default async function MarketingPerformance({workspace,days}:{workspace:string;days:number}){
 const {data,error}=await supabaseAdmin().rpc("marketing_performance",{p_workspace:workspace,p_days:days});
 if(error||!data)return <Section title="Marketing performance" className="mb-8"><Alert tone="warning">Attributed marketing performance is unavailable.</Alert></Section>;
 const report=data as Performance;
 return <Section title="Marketing performance" className="mb-8">
 <p className="text-sm text-muted mb-3">Live attributed messages only, excluding designated tests and older unlabelled records. Accepted means a recorded provider receipt. Opens and clicks count unique messages, not proven human intent. Rates use accepted messages as the denominator.</p>
 {report.total_groups>report.rows.length&&<Alert tone="warning">Showing {report.rows.length} of {report.total_groups} campaign/step groups, ordered by type and message-record count.</Alert>}
 {(["workflow","campaign"] as const).map(kind=><TableCard key={kind}><div className="px-5 pt-4"><CardTitle>{kind==="workflow"?"Workflow steps":"Bulk campaigns"}</CardTitle></div><div className="overflow-x-auto"><table className="table table-compact"><thead><tr><th>{kind==="workflow"?"Workflow / step":"Campaign"}</th><th>Channel</th><th className="num">Accepted</th><th className="num">Delivered</th><th className="num">Opened / read</th><th className="num">Clicked</th><th className="num">Confirmed action</th><th className="num">Unconfirmed / failed</th><th className="num">Queued records</th></tr></thead><tbody>{report.rows.filter(r=>r.kind===kind).map(r=><tr key={`${r.source_id}:${r.step}:${r.channel}`}><td>{kind==="workflow"?<Link className="link-quiet" href={`/automations/${r.source_id}`}>{r.title}</Link>:r.title}{r.step!==null&&<span className="text-xs text-muted block">Step {r.step+1}</span>}</td><td className="capitalize">{r.channel}</td><td className="num">{r.accepted}</td><td className="num">{rate(r.delivered,r.accepted)}</td><td className="num">{rate(r.opened,r.accepted)}</td><td className="num">{rate(r.clicked,r.accepted)}</td><td className="num">{r.confirmed}</td><td className="num">{r.not_confirmed}</td><td className="num">{r.queued}</td></tr>)}{!report.rows.some(r=>r.kind===kind)&&<tr><td colSpan={9} className="!py-6 text-center text-muted">No attributed live messages in this period.</td></tr>}</tbody></table></div></TableCard>)}
 </Section>;
}
