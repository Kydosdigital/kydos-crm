import {Resend} from "resend";
import {supabaseAdmin} from "./supabase/admin";

type BookingJob={id:string;workspace_id:string;claim_token:string;mode:"test"|"live";kind:string;audience:"attendee"|"owner";destination:string;start_time:string;title:string|null};
export function bookingEmailConfig(){
 const mode=process.env.BOOKING_EMAIL_MODE,slug=process.env.BOOKING_EMAIL_WORKSPACE_SLUG;
 if((mode!=="test"&&mode!=="live")||!slug||slug!==process.env.CALCOM_WEBHOOK_WORKSPACE_SLUG||!process.env.RESEND_API_KEY)return null;
 return {mode,slug} as const;
}
export function appointmentEmail(job:BookingJob,workspaceName:string){
 const date=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/London",dateStyle:"full",timeStyle:"short"}).format(new Date(job.start_time))+" (UK time)";
 const title=(job.title||"Appointment").replace(/[\r\n]+/g," ").slice(0,200);
 const heading=job.kind==="cancellation"?"Appointment cancelled":job.kind==="reschedule"?"Appointment rescheduled":job.kind==="confirmation"?"Appointment confirmed":"Appointment reminder";
 const message=job.kind==="cancellation"?"This appointment has been cancelled.":job.kind==="reschedule"?"This is the updated time for your appointment.":job.kind==="confirmation"?"Your appointment is confirmed.":"A reminder of your upcoming appointment.";
 return {subject:(job.mode==="test"?"[TEST] ":"")+heading,text:`${job.audience==="owner"?"An appointment is due.":message}\n\n${title}\n${date}\n\n${workspaceName}\nPlease refer to your original calendar invitation for meeting or rescheduling details.`};
}
export async function processBookingEmails(){
 const config=bookingEmailConfig();
 if(!config)return {accepted:0,unknown:0,blocked:0,paused:true};
 const db=supabaseAdmin();const {data:ws,error}=await db.from("workspaces").select("id,name,email_from,reply_to").eq("slug",config.slug).maybeSingle();
 if(error||!ws||!ws.email_from)throw Error("Booking email workspace or sender unavailable");
 const provider=new Resend(process.env.RESEND_API_KEY);
 let accepted=0,unknown=0,blocked=0;
 for(let i=0;i<5;i++){
  const claim=await db.rpc("claim_booking_email",{p_workspace:ws.id,p_mode:config.mode});
  if(claim.error||!Array.isArray(claim.data))throw Error("Booking email claim unavailable");
  if(!claim.data.length)break;
  const job=claim.data[0] as BookingJob;
  if(job.workspace_id!==ws.id||job.mode!==config.mode||!job.claim_token)throw Error("Booking email claim scope mismatch");
  const finish=async(status:string,receipt:string|null)=>{
    const result=await db.rpc("finish_booking_email",{p_workspace:ws.id,p_id:job.id,p_token:job.claim_token,p_status:status,p_provider:receipt});
    if(result.error||result.data!==true)throw Error("Booking email receipt not stored");
  };
  const check=await db.rpc("preflight_booking_email",{p_workspace:ws.id,p_id:job.id,p_token:job.claim_token});
  if(check.error)throw Error("Booking email preflight unavailable");
  if(check.data!==true){await finish("cancelled",null);blocked++;continue;}
  let receipt:string|null=null;
  try{
   const msg=appointmentEmail(job,ws.name);
   const result=await provider.emails.send({from:ws.email_from,to:job.destination,...msg,...(ws.reply_to?{replyTo:ws.reply_to}:{})});
   if(!result.error&&result.data?.id)receipt=result.data.id;
  }catch{ /* Unknown provider outcome: never retry automatically. */ }
  if(receipt){await finish("accepted",receipt);accepted++;}
  else{await finish("unknown",null);unknown++;}
 }
 return {accepted,unknown,blocked,paused:false};
}
