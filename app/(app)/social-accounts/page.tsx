import {requireStaff} from "@/lib/workspace";
import {supabaseServer} from "@/lib/supabase/server";
import {Page,PageHeader,Card,Alert,Badge} from "@/components/ui";
import Link from "next/link";

const platforms=[["facebook","Facebook"],["instagram","Instagram"],["linkedin","LinkedIn"],["tiktok","TikTok"],["x","X"],["google business","Google Business Profile"],["youtube","YouTube"],["pinterest","Pinterest"],["threads","Threads"]];
export default async function SocialAccounts(){
 const {ws}=await requireStaff();
 const db=await supabaseServer();
 const {data,error}=await db.from("social_accounts").select("id,platform,display_name,connection_status,created_at").eq("workspace_id",ws.id).order("created_at");
 const accounts=data??[];
 return <Page><PageHeader title="Social accounts" description="Manage the publishing accounts for this workspace."/>
 <div className="flex gap-3"><Link href="/calendar" className="btn btn-secondary">Social Planner</Link><Link href="/media" className="btn btn-secondary">Media library</Link></div>
 {error&&<Alert tone="danger">Social account inventory is unavailable. Check database migrations.</Alert>}
 <Card><p className="font-semibold">Connected accounts</p><p className="text-2xl font-semibold">{accounts.filter(a=>a.connection_status==="connected").length}</p><p className="text-sm text-muted">Automatic publishing is not enabled yet.</p></Card>
 <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{platforms.map(([key,name])=><Card key={key}><h2 className="font-semibold">{name}</h2>{accounts.filter(a=>a.platform===key).map(a=><div key={a.id} className="flex items-center justify-between gap-2 py-2"><span>{a.display_name}</span><Badge tone="outline">{a.connection_status}</Badge></div>)}{!accounts.some(a=>a.platform===key)&&<p className="text-sm text-muted">No accounts recorded</p>}<p className="text-xs text-muted">Connection setup not yet available</p></Card>)}</div>
 </Page>;
}
