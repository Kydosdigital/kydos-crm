// Helpers for building TwiML (Twilio's call instructions, which are XML).
// Anything inserted into TwiML must be escaped: a workspace called "Smith & Co"
// otherwise produces invalid XML, and Twilio plays an application error to the caller.

const XML_ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export function escapeXml(value: string | number | null | undefined) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => XML_ENTITIES[ch]);
}

/** True for a phone number in E.164 form, such as +447700900123. */
export function isE164(value: string | null | undefined) {
  return /^\+[1-9]\d{6,14}$/.test(value ?? "");
}
