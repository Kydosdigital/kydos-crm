import {requireAdmin} from "@/lib/workspace";
import {supabaseAdmin} from "@/lib/supabase/admin";
import {Alert,Card,Page,PageHeader} from "@/components/ui";
import {reviewWorkspaceNotification} from "../../actions";
export default async function Notifications({searchParams}:{searchParams:Promise<{error?:string}>}){
 const {ws}=await requireAdmin();const {error}=await searchParams;
 const {data,error:loadError}=await supabaseAdmin().from("workspace_notifications").select("id,subject,body,created_at,reviewed_at,email_status").eq("workspace_id",ws.id).order("created_at",{ascending:false}).limit(100);
 return <Page><PageHeader title="Notifications" description="Internal alerts for this workspace. The most recent 100 are shown."/>{(error||loadError)&&<Alert tone="danger">{error||"Notifications could not be loaded."}</Alert>}{!loadError&&!(data??[]).length&&<Card>No notifications yet.</Card>}{(data??[]).map(n=><Card key={n.id}><div className="flex flex-wrap items-start justify-between gap-2"><div><b>{n.subject}</b><p className="text-xs text-muted">{new Date(n.created_at).toLocaleString("en-GB",{timeZone:"Europe/London"})} · Email: {n.email_status.replaceAll("_"," ")}</p></div>{n.reviewed_at?<span className="text-xs text-muted">Reviewed</span>:<form action={reviewWorkspaceNotification}><input type="hidden" name="id" value={n.id}/><button className="btn btn-sm">Mark reviewed</button></form>}</div><p className="whitespace-pre-wrap text-sm">{n.body}</p></Card>)}</Page>;
}
