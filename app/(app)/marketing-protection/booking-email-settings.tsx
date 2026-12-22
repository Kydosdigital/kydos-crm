import {supabaseAdmin} from "@/lib/supabase/admin";
import {bookingEmailConfig} from "@/lib/bookingEmails";
import {saveBookingEmailMode} from "../../actions";
import {Card,CardTitle,Field,Alert} from "@/components/ui";
export default async function BookingEmailSettings({workspace,slug}:{workspace:string;slug:string}){
 const db=supabaseAdmin(),gate=bookingEmailConfig();
 const [settings,jobs]=await Promise.all([db.from("booking_email_settings").select("mode").eq("workspace_id",workspace).maybeSingle(),db.from("booking_email_jobs").select("id,kind,audience,due_at,status",{count:"exact"}).eq("workspace_id",workspace).order("created_at",{ascending:false}).limit(20)]);
 const enabled=gate?.slug===slug?gate.mode:"off";
 return <Card><CardTitle>Appointment emails</CardTitle>
 <p className="text-sm text-muted">Separate from marketing: confirmation, reschedule and cancellation for attendees, plus reminders 24 hours and one hour before the appointment for attendees and the configured owner. No SMS or promotional content. Switch off any duplicate Cal.com attendee notices before enabling live mode.</p>
 {(settings.error||jobs.error)?<Alert tone="danger">Booking email settings or queue unavailable.</Alert>:<>
 <p className="text-sm">Deployment permission: <b>{enabled}</b>. Workspace mode: <b>{settings.data?.mode??"off"}</b>. Only new verified booking events are queued after activation.</p>
 <form action={saveBookingEmailMode} className="flex flex-wrap gap-2 items-end">
 <Field label="Delivery mode"><select name="mode" className="input" defaultValue={settings.data?.mode??"off"}><option value="off">Off</option><option value="test" disabled={enabled!=="test"}>Test contacts only</option><option value="live" disabled={enabled!=="live"}>Live bookings</option></select></Field><button className="btn btn-secondary">Save booking email mode</button></form>
 <p className="text-sm text-muted">Latest 20 jobs ({jobs.count??0} total). Accepted means provider acknowledgement, not delivery. Unknown outcomes require manual review.</p>
 {(jobs.data??[]).map(j=><div key={j.id} className="border-b py-2 text-sm">{j.kind.replaceAll("_"," ")} · {j.audience} · {j.status} · {new Date(j.due_at).toLocaleString("en-GB",{timeZone:"Europe/London"})}</div>)}
 </>}
 </Card>;
}
