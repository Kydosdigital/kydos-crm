import { NextResponse } from "next/server";
import { googleAuthorization, googleWorkspaceConfig } from "@/lib/google-workspace-oauth";
import { googleWorkspaceSession } from "@/lib/google-workspace-session";

export async function GET(request: Request) {
  const config = googleWorkspaceConfig();
  if (!config || new URL(request.url).origin !== config.origin) {
    return NextResponse.redirect(new URL("/settings?google=unavailable#google-workspace", request.url));
  }
  const session = await googleWorkspaceSession();
  if (!session.ok) return NextResponse.redirect(new URL(session.redirect, config.origin));

  const { url, state, verifier } = googleAuthorization(config);
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "no-store");
  const { userId, workspaceId } = session;
  response.cookies.set(config.cookieName, JSON.stringify({ userId, workspaceId, state, verifier }), {
    httpOnly: true, secure: config.secure, sameSite: "lax", path: "/", maxAge: 600,
  });
  return response;
}
