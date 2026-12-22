import { NextResponse } from "next/server";
import { googleAuthorization, googleWorkspaceConfig, GOOGLE_SHEETS_SCOPES } from "@/lib/google-workspace-oauth";
import { googleWorkspaceSession } from "@/lib/google-workspace-session";

export async function GET(request: Request) {
  const config = googleWorkspaceConfig();
  const requestUrl = new URL(request.url);
  const sheets = requestUrl.searchParams.get("for") === "sheets";
  if (sheets && (!config || !process.env.GOOGLE_PICKER_API_KEY)) {
    return NextResponse.redirect(new URL("/contacts/import/sheets?google=unavailable", request.url));
  }
  if (!config || requestUrl.origin !== config.origin) {
    return NextResponse.redirect(new URL("/settings?google=unavailable#google-workspace", request.url));
  }
  const session = await googleWorkspaceSession();
  if (!session.ok) return NextResponse.redirect(new URL(session.redirect, config.origin));

  const { url, state, verifier } = googleAuthorization(config, sheets ? GOOGLE_SHEETS_SCOPES : undefined);
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "no-store");
  const { userId, workspaceId } = session;
  response.cookies.set(config.cookieName, JSON.stringify({ userId, workspaceId, state, verifier, sheets }), {
    httpOnly: true, secure: config.secure, sameSite: "lax", path: "/", maxAge: 600,
  });
  return response;
}
