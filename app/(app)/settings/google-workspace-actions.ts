"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { disconnectGoogleWorkspace, syncGmailWorkspace } from "@/lib/google-workspace";
import { googleWorkspaceSession } from "@/lib/google-workspace-session";

const SETTINGS = "/settings?google=";
const SECTION = "#google-workspace";

export async function syncGmailNow() {
  const session = await googleWorkspaceSession();
  if (!session.ok) redirect(session.redirect);
  let location = SETTINGS + "sync-error" + SECTION;
  try {
    const { count, more } = await syncGmailWorkspace(session.workspaceId);
    const query = new URLSearchParams({ google: "synced", imported: String(count), more: String(more) });
    location = "/settings?" + query + SECTION;
  } catch {
    // Keep Google API and database errors off the page.
  }
  revalidatePath("/inbox");
  redirect(location);
}

export async function disconnectGoogle(workspaceId: string, connectionId: string) {
  const session = await googleWorkspaceSession();
  if (!session.ok) redirect(session.redirect);
  const removed = workspaceId === session.workspaceId
    && await disconnectGoogleWorkspace(session.workspaceId, connectionId).catch(() => false);
  revalidatePath("/inbox");
  revalidatePath("/calendar");
  redirect(SETTINGS + (removed ? "disconnected" : "disconnect-error") + SECTION);
}
