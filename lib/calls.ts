import twilio from "twilio";
import { supabaseAdmin } from "./supabase/admin";
import { escapeXml, isE164 } from "./twiml";

/** Click-to-call: Twilio rings your mobile first, then bridges the contact. Number shown to them is your Twilio call number. */
export async function startCall(ws: { id: string; call_number: string | null; call_forward_number: string | null }, contact: { id: string; phone: string | null }) {
  if (!ws.call_number || !ws.call_forward_number) return { ok: false as const, error: "Set the Twilio call number and your mobile in Settings first" };
  if (!contact.phone) return { ok: false as const, error: "Contact has no phone number" };
  // Contact numbers are saved in E.164 form; refuse anything else rather than dial it.
  if (!isE164(contact.phone)) return { ok: false as const, error: "Contact phone number is not in international format (for example +447700900123)" };
  if (!process.env.TWILIO_ACCOUNT_SID || !process.env.TWILIO_AUTH_TOKEN) return { ok: false as const, error: "Calling is not set up: add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN in Vercel" };
  const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);
  const twiml = `<Response><Say voice="Polly.Amy" language="en-GB">Connecting you now.</Say><Dial callerId="${escapeXml(ws.call_number)}"><Number>${escapeXml(contact.phone)}</Number></Dial></Response>`;
  const call = await client.calls.create({ to: ws.call_forward_number, from: ws.call_number, twiml });
  await supabaseAdmin().from("call_logs").insert({ workspace_id: ws.id, contact_id: contact.id, direction: "out", from_number: ws.call_number, to_number: contact.phone, status: "started", sid: call.sid });
  return { ok: true as const };
}
