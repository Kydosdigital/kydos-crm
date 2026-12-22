import {reserveMarketingDispatch,type MarketingMode} from "./marketingProtection";
import {outlookInboxPages,outlookTextBody} from "./outlook-inbox";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "crypto";
import { linkify, trackHtml } from "./tracking";
import { supabaseAdmin } from "./supabase/admin";

const SCOPES = "offline_access User.Read Mail.Send Mail.ReadWrite";
const tenant = () => process.env.MICROSOFT_TENANT_ID!;
const appUrl = () => process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
export const redirectUri = () => `${appUrl()}/api/auth/microsoft/callback`;

const key = () => createHash("sha256").update(process.env.CRON_SECRET!).digest();
export function encrypt(text: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const enc = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString("base64")).join(".");
}
export function decrypt(blob: string) {
  const [iv, tag, enc] = blob.split(".").map((p) => Buffer.from(p, "base64"));
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
}

export function authUrl(state: string) {
  const p = new URLSearchParams({
    client_id: process.env.MICROSOFT_CLIENT_ID!,
    response_type: "code",
    redirect_uri: redirectUri(),
    response_mode: "query",
    scope: SCOPES,
    state,
    prompt: "select_account",
  });
  return `https://login.microsoftonline.com/${tenant()}/oauth2/v2.0/authorize?${p}`;
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(`https://login.microsoftonline.com/${tenant()}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.MICROSOFT_CLIENT_ID!,
      client_secret: process.env.MICROSOFT_CLIENT_SECRET!,
      scope: SCOPES,
      ...params,
    }),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error_description ?? "Microsoft token request failed");
  return json as { access_token: string; refresh_token?: string };
}

export const exchangeCode = (code: string) =>
  tokenRequest({ grant_type: "authorization_code", code, redirect_uri: redirectUri() });

async function accessToken(workspaceId: string) {
  const db = supabaseAdmin();
  const { data,error } = await db.from("mail_connections").select("*").eq("workspace_id", workspaceId).maybeSingle();
  if(error)throw Error("Outlook connection could not be read");
  if (!data) return null;
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: decrypt(data.refresh_token_enc) });
  if (t.refresh_token) {
    const saved=await db.from("mail_connections").update({refresh_token_enc:encrypt(t.refresh_token)},{count:"exact"}).eq("workspace_id",workspaceId).eq("refresh_token_enc",data.refresh_token_enc);
    if(saved.error||saved.count!==1)throw Error("Outlook refresh checkpoint changed");
  }
  return { token: t.access_token, account: data.account_email as string, lastSynced: data.last_synced_at as string | null };
}

export async function graphMe(token: string) {
  const r = await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const j = await r.json();
  return (j.mail ?? j.userPrincipalName) as string;
}

/** Sends a one-to-one email from the connected Outlook mailbox and logs it in the inbox. */
export async function sendFromOutlook(
  ws: { id: string },
  c: { id: string; email: string | null; email_opt_out?: boolean | null },
  subject: string,
  body: string,
  marketingMode?:MarketingMode,
) {
  const base = { workspace_id: ws.id, contact_id: c.id, channel: "email", direction: "out", subject, body };
  const db = supabaseAdmin();
  let msgId: string | undefined;
  try {
    if (!c.email) throw new Error("No email address");
    if (c.email_opt_out) throw new Error("Contact opted out");
    const a = await accessToken(ws.id);
    if (!a) throw new Error("Outlook is not connected");
    const { data: row } = await db.from("messages").insert({ ...base, status: "queued" }).select("id").single();
    msgId = row?.id;
    const plain = linkify(body).split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`).join("");
    const html = msgId ? trackHtml(plain, msgId) : plain;
    if(marketingMode){if(!msgId)throw new Error("Message audit record unavailable");const permit=await reserveMarketingDispatch(ws.id,c.id,msgId,"email",c.email,marketingMode);if(permit!=="allowed")throw new Error(permit);}
    const r = await fetch("https://graph.microsoft.com/v1.0/me/sendMail", {
      method: "POST",
      headers: { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: { subject, body: { contentType: "HTML", content: html }, toRecipients: [{ emailAddress: { address: c.email } }] },
        saveToSentItems: true,
      }),
    });
    if (!r.ok) throw new Error(`Graph sendMail ${r.status}: ${await r.text()}`);
    if (msgId) await db.from("messages").update({ status: "sent" }).eq("id", msgId);
    else await db.from("messages").insert({ ...base, status: "sent" });
    return { ok: true as const };
  } catch (e) {
    if (msgId) await db.from("messages").update({ status: "failed", error: String(e) }).eq("id", msgId);
    else await db.from("messages").insert({ ...base, status: "failed", error: String(e) });
    return { ok: false as const, error: String(e) };
  }
}

/** Imported mail and its reply event are committed together before advancing the inbox checkpoint. */
export async function syncInbox(workspaceId:string){
 const db=supabaseAdmin(),a=await accessToken(workspaceId);
 if(!a)return 0;
 const {token,account,lastSynced}=a;
 const now=Date.now(),since=new Date(lastSynced?Date.parse(lastSynced)-300_000:now-7*864e5).toISOString(),started=new Date(now).toISOString();
 const signal=AbortSignal.timeout(35_000);
 let stored=0,checkpoint=lastSynced;
 async function markSynced(value:string){
  if(checkpoint&&Date.parse(value)<=Date.parse(checkpoint))return;
  const update=db.from("mail_connections").update({last_synced_at:value},{count:"exact"}).eq("workspace_id",workspaceId).eq("account_email",account);
  const {error,count}=await (checkpoint?update.eq("last_synced_at",checkpoint):update.is("last_synced_at",null));
  if(error||count!==1)throw Error("Outlook inbox checkpoint changed");
  checkpoint=value;
 }
 for await(const page of outlookInboxPages(token,since,started,signal)){
  for(const message of page){
   signal.throwIfAborted();
   const from=message.from?.emailAddress?.address?.trim().toLowerCase();
   if(!from||from===account.toLowerCase()||from.includes("*"))continue;
   const known=await db.from("messages").select("id").eq("workspace_id",workspaceId).eq("channel","email").eq("direction","in").eq("provider_id",message.id).limit(1);
   if(known.error)throw Error("Could not check Outlook message identity");
   if(known.data?.length)continue;
   // Avoid loading message bodies for unknown or ambiguous CRM correspondents.
   const pattern=from.replace(/[\\%_]/g,"\\$&");
   const contacts=await db.from("contacts").select("email").eq("workspace_id",workspaceId).ilike("email",pattern).limit(2);
   if(contacts.error)throw Error("Could not match Outlook sender");
   if(contacts.data?.length!==1||contacts.data[0].email?.trim().toLowerCase()!==from)continue;
   const content=await outlookTextBody(message,token,signal);
   if(content===null)continue;
   const body=content.text.length>500000?content.text.slice(0,499960)+"\n[Message truncated by CRM import limit]":content.text;
   const result=await db.rpc("record_outlook_inbound",{p_workspace:workspaceId,p_sender:from,p_provider:message.id,p_received_at:message.receivedDateTime,p_subject:message.subject?.slice(0,2000)??null,p_body:body,p_automatic:content.automatic});
   if(result.error||!["stored","duplicate","unmatched"].includes(result.data))throw Error("Outlook message receipt could not be committed");
   if(result.data==="stored")stored++;
  }
  const last=page.at(-1);
  if(last)await markSynced(last.receivedDateTime);
 }
 await markSynced(started);
 return stored;
}

export async function syncAllInboxes() {
  const { data,error } = await supabaseAdmin().from("mail_connections").select("workspace_id");
  if(error)return {stored:0,failed:1};
  let total=0,failed=0;
  for (const row of data ?? []) {
    try { total += await syncInbox(row.workspace_id); } catch { failed++;console.error("Outlook sync failed"); }
  }
  return {stored:total,failed};
}
