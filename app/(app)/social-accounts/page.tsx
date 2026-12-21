import {requireStaff} from "@/lib/workspace";
import {supabaseServer} from "@/lib/supabase/server";
import {Page,PageHeader,Card,Alert,Badge} from "@/components/ui";
import {metaSession,metaAdminSession} from "@/lib/meta-session";
import {isUuid} from "@/lib/meta-connection";
import Link from "next/link";

const platforms=[["facebook","Facebook"],["instagram","Instagram"],["linkedin","LinkedIn"],["tiktok","TikTok"],["x","X"],["google business","Google Business Profile"],["youtube","YouTube"],["pinterest","Pinterest"],["threads","Threads"]];
const notices:Record<string,string>={invalid:"Invalid Meta connection request. Please start again.",expired:"Connection expired. Please start again.",failed:"Meta connection failed or no eligible pages were returned. Verify permissions and try again.",selection_failed:"Unable to connect the selected destinations. They may already belong to another workspace.",connected:"Selected social accounts connected.",disconnected:"Local access to this account has been removed.",disconnect_failed:"Unable to disconnect this account."};
export default async function SocialAccounts({searchParams}:{searchParams:Promise<{session?:string;notice?:string}>}){
 const {ws}=await requireStaff();
 const {session,notice}=await searchParams;
 const db=await supabaseServer();
 const {data,error}=await db.from("social_accounts").select("id,platform,display_name,connection_status,created_at").eq("workspace_id",ws.id).order("created_at");
 const accounts=data??[];
 const pilot=await metaSession();
 const safetyAdmin=pilot??await metaAdminSession();
 let choices:{id:string;platform:string;display_name:string}[]=[];
 if(pilot&&session&&isUuid(session)){
  const {data:pending}=await pilot.admin.from("meta_connect_sessions").select("id").eq("workspace_id",ws.id).eq("id",session).eq("user_id",pilot.user).eq("status","ready").gt("expires_at",new Date().toISOString()).maybeSingle();
  if(pending){
   const {data:list}=await pilot.admin.from("meta_connect_candidates").select("id,platform,display_name").eq("workspace_id",ws.id).eq("session_id",pending.id).order("platform").order("display_name");
   choices=list??[];
  }
 }
 return <Page><PageHeader title="Social accounts" description="Manage the publishing accounts for this workspace."/>
 <div className="flex gap-3 flex-wrap"><Link href="/calendar" className="btn btn-secondary">Social Planner</Link><Link href="/media" className="btn btn-secondary">Media library</Link></div>
 {error&&<Alert tone="danger">Social account inventory is unavailable. Check database migrations.</Alert>}
 {notice&&notices[notice]&&<Alert tone={notice==="connected"||notice==="disconnected"?"success":"danger"}>{notices[notice]}</Alert>}
 <Card><p className="font-semibold">Connected accounts</p><p className="text-2xl font-semibold">{accounts.filter(a=>a.connection_status==="connected").length}</p><p className="text-sm text-muted">Automatic publishing is not enabled yet.</p>
 {pilot&&!error&&<form action="/api/social/meta/start" method="post" className="mt-4"><button className="btn btn-primary">Connect Facebook or Instagram</button><p className="text-xs text-muted mt-2">Choose the Pages and professional Instagram accounts you manage. Only selected accounts will be connected to this workspace.</p></form>}
 {!pilot&&<p className="text-xs text-muted">Meta connection is not enabled for this workspace.</p>}</Card>
 {!!choices.length&&<Card><h2 className="font-semibold mb-2">Choose publishing accounts</h2><form action="/api/social/meta/select" method="post" className="flex flex-col gap-3"><input type="hidden" name="session" value={session}/>{choices.map(c=><label key={c.id} className="check-row"><input type="checkbox" name="candidate" value={c.id} className="checkbox"/><span>{c.display_name} ({c.platform})</span></label>)}<button className="btn btn-primary">Connect selected accounts</button></form></Card>}
 <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{platforms.map(([key,name])=><Card key={key}><h2 className="font-semibold">{name}</h2>{accounts.filter(a=>a.platform===key).map(a=><div key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><span>{a.display_name}</span><Badge tone="outline">{a.connection_status}</Badge>{safetyAdmin&&["facebook","instagram"].includes(key)&&a.connection_status==="connected"&&<form action="/api/social/meta/disconnect" method="post"><input type="hidden" name="account" value={a.id}/><button className="btn btn-secondary">Disconnect</button></form>}</div>)}{!accounts.some(a=>a.platform===key)&&<p className="text-sm text-muted">No accounts recorded</p>}{!["facebook","instagram"].includes(key)&&<p className="text-xs text-muted">Connection setup not yet available</p>}</Card>)}</div>
 </Page>;
}
