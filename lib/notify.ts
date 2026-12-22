import { Resend } from "resend";
import { supabaseAdmin } from "./supabase/admin";

/** Persist an internal owner/admin alert, and send email if configured. Never send SMS. */
export async function notifyOwner(workspaceId: string, subject: string, body: string) {
  const db=supabaseAdmin();
  const {data:ws,error:workspaceError}=await db.from("workspaces").select("name,email_from,notify_email").eq("id",workspaceId).single();
  if(workspaceError||!ws)return false;
  const configured=!!(ws.notify_email&&ws.email_from&&process.env.RESEND_API_KEY);
  const {data:row,error:insertError}=await db.from("workspace_notifications").insert({workspace_id:workspaceId,subject,body,email_status:configured?"pending":"not_configured"}).select("id").single();
  // Do not create an unaudited external alert if the database write failed.
  if(insertError||!row){console.error("Internal notification could not be recorded");return false;}
  if(!configured)return true;
  let status="sent";
  try {
    const {data,error}=await new Resend(process.env.RESEND_API_KEY).emails.send({from:ws.email_from!,to:ws.notify_email!,subject:`[${ws.name}] ${subject}`,text:body});
    if(error||!data?.id)status="failed";
  } catch {status="failed";}
  const {error:receiptError}=await db.from("workspace_notifications").update({email_status:status}).eq("workspace_id",workspaceId).eq("id",row.id);
  if(receiptError)console.error("Internal notification email status could not be saved");
  return true; // The durable in-app alert was created; email outcome is visible independently.
}
