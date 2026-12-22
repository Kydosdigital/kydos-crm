import { getWorkspaces, currentRole } from "./workspace";
import { supabaseServer } from "./supabase/server";

type Session = { ok: true; userId: string; workspaceId: string } | { ok: false; redirect: string };

export async function googleWorkspaceSession(): Promise<Session> {
  const db = await supabaseServer();
  const { data, error } = await db.auth.getUser();
  if (error || !data.user) return { ok: false, redirect: "/login" };
  const assurance = await db.auth.mfa.getAuthenticatorAssuranceLevel();
  if (assurance.error) return { ok: false, redirect: "/login" };
  if (assurance.data.nextLevel === "aal2" && assurance.data.currentLevel !== "aal2") {
    return { ok: false, redirect: "/auth/mfa" };
  }
  const { active } = await getWorkspaces();
  if (!active) return { ok: false, redirect: "/settings" };
  const role = await currentRole(active.id);
  if (role !== "owner" && role !== "admin") return { ok: false, redirect: "/contacts" };
  return { ok: true, userId: data.user.id, workspaceId: active.id };
}
