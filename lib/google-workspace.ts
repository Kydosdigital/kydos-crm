import { simpleParser } from "mailparser";
import {
  decryptGoogleToken, encryptGoogleToken, GoogleApiError, googleToken, googleWorkspaceConfig, requestGoogle,
} from "./google-workspace-oauth";
import { supabaseAdmin } from "./supabase/admin";

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const CALENDAR = "https://www.googleapis.com/calendar/v3/freeBusy";
const CONTACT_EMAIL = /^[^\s<>,;:*@"\\]+@[a-z\d][a-z\d.-]*\.[a-z\d-]+$/i;
const PAGE_SIZE = 12;
const OVERLAP_SECONDS = 300;

type Connection = {
  workspace_id: string;
  connection_id: string;
  account_email: string;
  refresh_token_enc: string;
  last_synced_at: string;
  sync_until: string | null;
  sync_page: string | null;
};

export async function googleConnectionStatus(workspaceId: string) {
  if (!googleWorkspaceConfig()) return { configured: false, connection: null, unavailable: false } as const;
  const { data, error } = await supabaseAdmin().from("google_workspace_connections")
    .select("connection_id,account_email,last_synced_at").eq("workspace_id", workspaceId).maybeSingle();
  return { configured: true, connection: data, unavailable: !!error } as const;
}

async function connectionFor(workspaceId: string) {
  const { data, error } = await supabaseAdmin().from("google_workspace_connections")
    .select("*").eq("workspace_id", workspaceId).maybeSingle<Connection>();
  if (error) throw new Error("Google Workspace connection could not be read");
  return data;
}

async function googleAccess(workspaceId: string) {
  const config = googleWorkspaceConfig();
  if (!config) return null;
  const connection = await connectionFor(workspaceId);
  if (!connection) return null;
  const refresh_token = decryptGoogleToken(config.key, workspaceId, connection.refresh_token_enc);
  const token = await googleToken(config, { grant_type: "refresh_token", refresh_token });
  if (!token.access_token) throw new Error("Missing Google access token");
  if (token.refresh_token && token.refresh_token !== refresh_token) {
    const { error } = await supabaseAdmin().from("google_workspace_connections")
      .update({ refresh_token_enc: encryptGoogleToken(config.key, workspaceId, token.refresh_token) })
      .eq("workspace_id", workspaceId).eq("connection_id", connection.connection_id)
      .eq("refresh_token_enc", connection.refresh_token_enc);
    if (error) throw new Error("Could not store refreshed Google credentials");
  }
  return { connection, headers: { Authorization: "Bearer " + token.access_token } };
}

export async function disconnectGoogleWorkspace(workspaceId: string, connectionId: string) {
  const config = googleWorkspaceConfig();
  if (!config) return false;
  const connection = await connectionFor(workspaceId);
  if (!connection) return true;
  if (connection.connection_id !== connectionId) return false;
  const token = decryptGoogleToken(config.key, workspaceId, connection.refresh_token_enc);
  try {
    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST", body: new URLSearchParams({ token }),
      redirect: "error", signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      if (response.status !== 400 || result.error !== "invalid_token") return false;
    }
  } catch {
    return false;
  }
  const { error, count } = await supabaseAdmin().from("google_workspace_connections")
    .delete({ count: "exact" }).eq("workspace_id", workspaceId).eq("connection_id", connection.connection_id);
  return !error && count === 1;
}

export async function sendFromGmail(
  workspaceId: string,
  contact: { id: string; email: string | null; email_opt_out: boolean },
  subject: string,
  body: string,
) {
  if (!contact.email || !CONTACT_EMAIL.test(contact.email) || contact.email_opt_out) return "recipient";
  // Limit lines to the RFC 2047 encoded-word size. Fold instead of truncating the subject.
  const words: string[] = [];
  let chunk = "";
  for (const character of subject.replace(/[\r\n\t]+/g, " ").trim()) {
    if (Buffer.byteLength(chunk + character) > 42) {
      words.push(Buffer.from(chunk).toString("base64"));
      chunk = "";
    }
    chunk += character;
  }
  if (chunk) words.push(Buffer.from(chunk).toString("base64"));
  const subjectHeader = words.map((word) => "=?UTF-8?B?" + word + "?=").join("\r\n ");
  let access;
  try {
    access = await googleAccess(workspaceId);
  } catch {
    return "unavailable";
  }
  if (!access) return "unavailable";
  const sender = access.connection.account_email;
  if (!CONTACT_EMAIL.test(sender)) return "unavailable";

  const db = supabaseAdmin();
  const { data: queued, error } = await db.from("messages").insert({
    workspace_id: workspaceId, contact_id: contact.id, channel: "email", direction: "out",
    subject, body, status: "queued",
  }).select("id").single();
  if (error || !queued) return "unavailable";

  const message = [
    "From: " + sender,
    "To: " + contact.email,
    "Subject: " + subjectHeader,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    Buffer.from(body).toString("base64").match(/.{1,76}/g)?.join("\r\n") ?? "",
  ].join("\r\n");
  let result: { id?: string };
  try {
    result = await requestGoogle<{ id?: string }>(GMAIL + "/messages/send", {
      method: "POST",
      headers: { ...access.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ raw: Buffer.from(message).toString("base64url") }),
    });
  } catch (error) {
    if (error instanceof GoogleApiError && error.status < 500) {
      await db.from("messages").update({ status: "failed", error: "Gmail rejected the send" })
        .eq("workspace_id", workspaceId).eq("id", queued.id);
      return "rejected";
    }
    return "unknown";
  }
  if (!result.id) return "unknown";
  const updated = await db.from("messages").update({ status: "sent", provider_id: "gmail:" + result.id })
    .eq("workspace_id", workspaceId).eq("id", queued.id);
  return updated.error ? "unlogged" : "sent";
}

type MailMetadata = {
  payload?: { headers?: { name: string; value: string }[] };
  internalDate?: string;
  sizeEstimate?: number;
  snippet?: string;
  labelIds?: string[];
};

async function importMail(access: NonNullable<Awaited<ReturnType<typeof googleAccess>>>, id: string) {
  const { connection, headers } = access;
  const workspaceId = connection.workspace_id;
  const providerId = "gmail:" + id;
  const db = supabaseAdmin();
  const existing = await db.from("messages").select("id").eq("workspace_id", workspaceId)
    .eq("provider_id", providerId).maybeSingle();
  if (existing.error) throw new Error("Could not check for an existing Gmail message");
  if (existing.data) return false;
  const messageUrl = GMAIL + "/messages/" + encodeURIComponent(id);
  let metadata: MailMetadata;
  try {
    metadata = await requestGoogle<MailMetadata>(
      messageUrl + "?format=metadata&metadataHeaders=From&metadataHeaders=Subject", { headers },
    );
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404) return false;
    throw error;
  }
  if (!metadata.labelIds?.includes("INBOX") || metadata.labelIds.includes("SENT")) return false;
  const header = (name: string) => metadata.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? "";
  const from = header("from").replace(/[\r\n]/g, " ");
  const parsedFrom = await simpleParser("From: " + from + "\r\n\r\n");
  const email = parsedFrom.from?.value.length === 1 ? parsedFrom.from.value[0]?.address?.toLowerCase() : undefined;
  if (!email || !CONTACT_EMAIL.test(email) || email === connection.account_email) return false;
  const emailPattern = email.replace(/[\\%_]/g, "\\$&");
  const { data: contacts, error: contactError } = await db.from("contacts").select("id")
    .eq("workspace_id", workspaceId).ilike("email", emailPattern).limit(2);
  if (contactError) throw new Error("Could not match Gmail sender");
  if (contacts?.length !== 1) return false;
  const receivedAt = new Date(Number(metadata.internalDate));
  if (!Number.isFinite(receivedAt.getTime())) return false;
  const after = new Date(connection.last_synced_at).getTime() - OVERLAP_SECONDS * 1000;
  if (receivedAt.getTime() < after) return false;

  // Buffer only bounded messages from matched contacts. Large emails retain Gmail's preview.
  let subject = header("subject") || null;
  let body = "[Gmail preview]\n" + (metadata.snippet ?? "");
  if (metadata.sizeEstimate && metadata.sizeEstimate <= 2_000_000) {
    try {
      const payload = await requestGoogle<{ raw?: string }>(messageUrl + "?format=raw", { headers });
      if (payload.raw && payload.raw.length <= 2_700_000) {
        const parsed = await simpleParser(Buffer.from(payload.raw, "base64url"), {
          skipImageLinks: true, skipTextToHtml: true,
        });
        subject = parsed.subject ?? subject;
        body = parsed.text || (parsed.html ? body : "");
      }
    } catch (error) {
      if (error instanceof GoogleApiError && error.status === 404) return false;
      throw error;
    }
  }
  const result = await db.rpc("import_google_workspace_message", {
    p_workspace: workspaceId, p_connection: connection.connection_id, p_contact: contacts[0].id, p_email: email,
    p_provider_id: providerId, p_subject: subject, p_body: body, p_received_at: receivedAt.toISOString(),
  });
  if (result.error) throw new Error("Could not store Gmail message");
  return result.data === true;
}

export async function syncGmailWorkspace(workspaceId: string) {
  const access = await googleAccess(workspaceId);
  if (!access) throw new Error("Google Workspace is unavailable");
  const { connection, headers } = access;
  const db = supabaseAdmin();
  const until = connection.sync_until ?? new Date(Math.floor(Date.now() / 1000) * 1000).toISOString();
  const after = Math.floor(new Date(connection.last_synced_at).getTime() / 1000) - OVERLAP_SECONDS;
  const before = Math.floor(Date.parse(until) / 1000);
  const params = new URLSearchParams({ labelIds: "INBOX", q: "after:" + after + " before:" + before, maxResults: String(PAGE_SIZE) });
  if (connection.sync_page) params.set("pageToken", connection.sync_page);

  const page = await requestGoogle<{ messages?: { id: string }[]; nextPageToken?: string }>(
    GMAIL + "/messages?" + params, { headers },
  );
  let count = 0;
  const ids = (page.messages ?? []).map(({ id }) => id);
  for (let offset = 0; offset < ids.length; offset += 4) {
    const imported = await Promise.all(ids.slice(offset, offset + 4).map((id) => importMail(access, id)));
    count += imported.filter(Boolean).length;
  }

  const more = !!page.nextPageToken;
  let checkpoint = db.from("google_workspace_connections").update({
    last_synced_at: more ? connection.last_synced_at : until,
    sync_until: more ? until : null,
    sync_page: page.nextPageToken ?? null,
  }).eq("workspace_id", workspaceId).eq("connection_id", connection.connection_id)
    .eq("last_synced_at", connection.last_synced_at);
  checkpoint = connection.sync_page ? checkpoint.eq("sync_page", connection.sync_page) : checkpoint.is("sync_page", null);
  const saved = await checkpoint;
  if (saved.error) throw new Error("Could not save Gmail sync checkpoint");
  return { count, more };
}

export async function syncScheduledGmail() {
  if (!googleWorkspaceConfig()) return { synced: 0, failed: 0 };
  const db = supabaseAdmin();
  const { data, error } = await db.from("google_workspace_connections").select("workspace_id,connection_id")
    .order("last_attempt_at", { ascending: true, nullsFirst: true }).order("workspace_id").limit(8);
  if (error) throw new Error("Could not list Gmail connections");
  const results = await Promise.allSettled((data ?? []).map(async (row) => {
    const attempt = await db.from("google_workspace_connections").update({ last_attempt_at: new Date().toISOString() })
      .eq("workspace_id", row.workspace_id).eq("connection_id", row.connection_id);
    if (attempt.error) throw new Error("Could not record Gmail sync attempt");
    return syncGmailWorkspace(row.workspace_id);
  }));
  return {
    synced: results.reduce((n, result) => n + (result.status === "fulfilled" ? result.value.count : 0), 0),
    failed: results.filter((result) => result.status === "rejected").length,
  };
}

export async function upcomingGoogleAvailability(workspaceId: string) {
  const access = await googleAccess(workspaceId);
  if (!access) return null;
  const now = Date.now();
  const result = await requestGoogle<{
    calendars?: Record<string, { busy?: { start: string; end: string }[]; errors?: unknown[] }>;
  }>(CALENDAR, {
    method: "POST",
    headers: { ...access.headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      timeMin: new Date(now).toISOString(),
      timeMax: new Date(now + 30 * 864e5).toISOString(),
      items: [{ id: access.connection.account_email }],
    }),
  });
  const calendar = result.calendars?.[access.connection.account_email];
  if (!calendar || calendar.errors?.length) throw new Error("Google Calendar availability is unavailable");
  return (calendar.busy ?? [])
    .filter((period) => Number.isFinite(Date.parse(period.start)) && Date.parse(period.end) > Date.parse(period.start))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
    .slice(0, 25);
}
