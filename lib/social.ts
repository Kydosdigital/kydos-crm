import { fireTrigger } from "./automation";
import { ownsSharedMetaConnection } from "./meta-workspace";
import { supabaseAdmin } from "./supabase/admin";

const GRAPH = "https://graph.facebook.com/v23.0";
export type SocialChannel = "messenger" | "instagram";
const KEY: Record<SocialChannel, string> = { messenger: "messenger_psid", instagram: "instagram_id" };
type MetaConversation = {
  messages?: { data?: { id: string; message?: string; from?: { id: string } }[] };
};

/** Finds or creates the contact for a Messenger/Instagram sender and logs the inbound message. */
export async function receiveSocialDM(wsId: string, channel: SocialChannel, senderId: string, text: string, mid: string) {
  const db = supabaseAdmin();
  const key = KEY[channel];
  const { data: existing } = await db.from("contacts").select("id").eq("workspace_id", wsId).eq(`custom->>${key}`, senderId).maybeSingle();
  let id = existing?.id as string | undefined;
  if (!id) {
    let first: string | undefined, last: string | undefined;
    try {
      const r = await fetch(`${GRAPH}/${senderId}?fields=${channel === "messenger" ? "first_name,last_name" : "name,username"}`, { headers: { Authorization: `Bearer ${process.env.META_PAGE_TOKEN}` } });
      const j = await r.json();
      if (channel === "messenger") { first = j.first_name; last = j.last_name; } else { first = j.name ?? j.username; }
    } catch { /* name is optional */ }
    const { data } = await db.from("contacts").insert({ workspace_id: wsId, first_name: first ?? null, last_name: last ?? null, source: `${channel}-dm`, tags: [`${channel}-dm`], custom: { [key]: senderId } }).select("id").single();
    id = data?.id;
  }
  if (!id) return;
  await db.from("messages").insert({ workspace_id: wsId, contact_id: id, channel, direction: "in", body: text, status: "received", provider_id: mid });
  await fireTrigger(wsId, id, { type: "reply_received" }, { channel });
}

/**
 * Pulls recent Messenger and Instagram conversations from the Page and imports anything the webhook missed.
 * Safe to run repeatedly: messages already stored (matched by Meta message id) are skipped.
 */
export async function syncSocialInbox(wsId: string) {
  if (!ownsSharedMetaConnection(wsId)) return { imported: 0, error: "Facebook and Instagram are not connected to this workspace." };
  const token = process.env.META_PAGE_TOKEN;
  const pageId = process.env.META_PAGE_ID;
  if (!token || !pageId) return { imported: 0, error: "Facebook Page is not configured." };
  const db = supabaseAdmin();
  let imported = 0;
  try {
    for (const channel of ["messenger", "instagram"] as SocialChannel[]) {
      const ownId: string | undefined = channel === "instagram" ? process.env.META_INSTAGRAM_ACCOUNT_ID : pageId;
      if (!ownId) continue;
      const r = await fetch(`${GRAPH}/${pageId}/conversations?platform=${channel}&limit=25&fields=messages.limit(15){id,message,from,created_time}`, { headers: { Authorization: `Bearer ${token}` } });
      const j = await r.json() as { data?: MetaConversation[]; error?: { message: string } };
      if (!r.ok) return { imported, error: j?.error?.message ?? `Meta ${r.status}` };
      for (const conv of j.data ?? []) {
        for (const m of [...(conv.messages?.data ?? [])].reverse()) {
          if (!m.message) continue;
          const { data: dup } = await db.from("messages").select("id").eq("workspace_id", wsId).eq("provider_id", m.id).maybeSingle();
          if (dup) continue;
          if (m.from?.id && m.from.id !== ownId && m.from.id !== pageId) {
            await receiveSocialDM(wsId, channel, m.from.id, m.message, m.id);
            imported++;
          }
        }
      }
    }
    return { imported };
  } catch (e) { return { imported, error: String(e) }; }
}

/** Replies to a Messenger/Instagram contact under Meta's human-agent messaging policy. */
export async function sendSocialDM(wsId: string, c: { id: string; custom: Record<string, unknown> | null }, channel: SocialChannel, body: string) {
  if (!ownsSharedMetaConnection(wsId)) return { ok: false as const, error: "Facebook and Instagram are not connected to this workspace." };
  const db = supabaseAdmin();
  const base = { workspace_id: wsId, contact_id: c.id, channel, direction: "out", body };
  try {
    const rid = (c.custom ?? {})[KEY[channel]];
    if (!rid) throw new Error(`This contact has no ${channel} identity`);
    if (!process.env.META_PAGE_TOKEN) throw new Error("META_PAGE_TOKEN is not set");
    const pageId = process.env.META_PAGE_ID;
    if (!pageId || (channel === "instagram" && !process.env.META_INSTAGRAM_ACCOUNT_ID)) throw new Error("This Meta account is not configured.");
    const r = await fetch(`${GRAPH}/${pageId}/messages`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.META_PAGE_TOKEN}` },
      body: JSON.stringify({ recipient: { id: String(rid) }, message: { text: body }, messaging_type: "MESSAGE_TAG", tag: "HUMAN_AGENT" }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j?.error?.message ?? `Meta ${r.status}`);
    await db.from("messages").insert({ ...base, status: "sent", provider_id: j.message_id });
    return { ok: true as const };
  } catch (e) {
    await db.from("messages").insert({ ...base, status: "failed", error: String(e) });
    return { ok: false as const, error: String(e) };
  }
}
