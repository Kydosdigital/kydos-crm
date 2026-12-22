"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { syncInbox } from "@/lib/outlook";
import { requireAdmin } from "@/lib/workspace";

export async function syncOutlookNow(expectedWorkspace: string) {
  const { ws } = await requireAdmin();
  const back = "/settings?outlook=";
  if (ws.id !== expectedWorkspace) redirect(back + "workspace-changed#outlook");

  let synced: number | null;
  try {
    synced = await syncInbox(ws.id);
  } catch {
    redirect(back + "sync-error#outlook");
  }
  if (synced === null) redirect(back + "missing#outlook");
  revalidatePath("/inbox");
  redirect(back + "synced&imported=" + synced + "#outlook");
}
