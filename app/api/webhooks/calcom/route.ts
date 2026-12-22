import { createHmac, timingSafeEqual } from "crypto";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sendMetaEvent } from "@/lib/capi";
import { notifyOwner } from "@/lib/notify";

// A single Cal.com signing secret must be bound to one explicitly configured workspace.
export async function POST(req: Request) {
  const raw = await req.text();
  const secret=process.env.CALCOM_WEBHOOK_SECRET;
  const expected = createHmac("sha256", secret ?? "").update(raw).digest("hex");
  const a = Buffer.from(req.headers.get("x-cal-signature-256") ?? ""), b = Buffer.from(expected);
  if (!secret || a.length !== b.length || !timingSafeEqual(a, b)) return new Response("Invalid signature", { status: 403 });
  const slug = new URL(req.url).searchParams.get("ws");
  if(!process.env.CALCOM_WEBHOOK_WORKSPACE_SLUG||slug!==process.env.CALCOM_WEBHOOK_WORKSPACE_SLUG)return new Response("Workspace not authorised",{status:403});
  let ev:{triggerEvent:string;payload?:{uid?:string;rescheduleUid?:string;title?:string;startTime?:string;endTime?:string;attendees?:{name?:string;email?:string}[]}};
  try{ev=JSON.parse(raw);}catch{return new Response("Invalid payload",{status:400});}
  if(!["BOOKING_CREATED","BOOKING_RESCHEDULED","BOOKING_CANCELLED"].includes(ev?.triggerEvent))return new Response("ok");
  const pl=ev.payload,att=pl?.attendees?.[0];
  if(!pl?.uid||!att?.email)return new Response("Missing booking identity",{status:400});
  const db=supabaseAdmin();
  const {data:ws,error:workspaceError}=await db.from("workspaces").select("id").eq("slug",slug).maybeSingle();
  if(workspaceError||!ws)return new Response("Workspace unavailable",{status:503});
  const {data:result,error}=await db.rpc("record_calcom_booking_event",{p_workspace:ws.id,p_kind:ev.triggerEvent,p_uid:pl.uid,p_reschedule_uid:pl.rescheduleUid??null,p_email:att.email,p_name:att.name??null,p_title:pl.title??null,p_start:pl.startTime??null,p_end:pl.endTime??null});
  if(error||!result?.contact_id)return new Response("Booking processing unavailable",{status:503});
  if(result.created===true){
    // Workflow enrolment is already committed. These best-effort external notifications never replay the booking.
    try{await notifyOwner(ws.id,`${ev.triggerEvent.replace("BOOKING_","Booking ").toLowerCase()}: ${att.name??att.email}`,`${pl.title??""}\n${pl.startTime??""}`);}catch{console.error("Booking owner notification failed");}
    if(ev.triggerEvent!=="BOOKING_CANCELLED"){try{await sendMetaEvent(ws.id,result.contact_id,"Schedule");}catch{console.error("Booking conversion signal failed");}}
  }
  return new Response("ok");
}
