import { randomUUID } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { googleWorkspaceSession } from "@/lib/google-workspace-session";
import {
  encryptGoogleToken, googleToken, googleWorkspaceConfig, grantedGoogleScopes, requestGoogle, GOOGLE_SHEETS_SCOPES,
} from "@/lib/google-workspace-oauth";
import { supabaseAdmin } from "@/lib/supabase/admin";

export async function GET(request: NextRequest) {
  const config = googleWorkspaceConfig();
  const url = new URL(request.url);
  function finish(path: string) {
    const response = NextResponse.redirect(new URL(path, config?.origin ?? url.origin));
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    if (config) response.cookies.set(config.cookieName, "", {
      httpOnly: true, secure: config.secure, sameSite: "lax", path: "/", maxAge: 0,
    });
    return response;
  }
  let flow: { state?: string; verifier?: string; userId?: string; workspaceId?: string; sheets?: boolean } | undefined;
  const settings = (status: string) => finish(flow?.sheets === true
    ? "/contacts/import/sheets?google=" + status
    : "/settings?google=" + status + "#google-workspace");
  if (!config || url.origin !== config.origin) return settings("unavailable");
  const pending = request.cookies.get(config.cookieName)?.value;
  const state = url.searchParams.get("state");
  if (!pending || !state) return settings("expired");
  try {
    flow = JSON.parse(pending);
  } catch {
    return settings("expired");
  }
  if (!flow || state !== flow.state || !flow.verifier) return settings("expired");
  const session = await googleWorkspaceSession();
  if (!session.ok) return finish(session.redirect);
  if (flow.userId !== session.userId || flow.workspaceId !== session.workspaceId) return settings("expired");
  if (url.searchParams.has("error")) return settings("cancelled");
  const code = url.searchParams.get("code");
  if (!code) return settings("expired");

  try {
    const token = await googleToken(config, {
      grant_type: "authorization_code", code, code_verifier: flow.verifier, redirect_uri: config.redirectUri,
    });
    if (flow.sheets === true) {
      if (!process.env.GOOGLE_PICKER_API_KEY || token.scope?.trim() !== GOOGLE_SHEETS_SCOPES[0]) {
        return settings("permissions");
      }
      if (!token.access_token || !token.refresh_token) return settings("unavailable");
      const { error } = await supabaseAdmin().from("google_sheets_connections").upsert({
        workspace_id: session.workspaceId,
        user_id: session.userId,
        refresh_token_enc: encryptGoogleToken(config.key, `${session.workspaceId}:${session.userId}:sheets`, token.refresh_token),
      }, { onConflict: "workspace_id,user_id" });
      return settings(error ? "unavailable" : "connected");
    }
    if (!grantedGoogleScopes(token.scope)) return settings("permissions");
    if (!token.access_token || !token.refresh_token) return settings("unavailable");
    const profile = await requestGoogle<{ emailAddress?: string }>(
      "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      { headers: { Authorization: "Bearer " + token.access_token } },
    );
    const email = profile.emailAddress?.toLowerCase();
    if (!email) return settings("unavailable");
    const { error } = await supabaseAdmin().from("google_workspace_connections").upsert({
      workspace_id: session.workspaceId,
      connection_id: randomUUID(),
      account_email: email,
      refresh_token_enc: encryptGoogleToken(config.key, session.workspaceId, token.refresh_token),
      last_synced_at: new Date().toISOString(),
      sync_page: null,
      sync_until: null,
    }, { onConflict: "workspace_id" });
    if (error) return settings(error.code === "23505" ? "mailbox-in-use" : "unavailable");
    return settings("connected");
  } catch {
    return settings("unavailable");
  }
}
