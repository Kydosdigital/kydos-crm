import { supabaseAdmin } from "./supabase/admin";

/** Privileged membership lookup must always be restricted to the active workspace. */
export async function validTaskAssignee(workspaceId: string, userId: string): Promise<boolean> {
  if (!userId) return true;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return false;
  const { data, error } = await supabaseAdmin().from("workspace_members")
    .select("user_id,role").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  return !error && !!data && ["owner", "admin", "member"].includes(data.role);
}
