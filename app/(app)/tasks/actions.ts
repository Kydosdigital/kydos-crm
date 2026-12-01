"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { validTaskAssignee } from "@/lib/task-assignee";
import { taskDueAt } from "@/lib/task-dates";

function reject(message: string): never {
  redirect(`/tasks?error=${encodeURIComponent(message)}`);
}

/** Create a standalone task with an optional staff assignee. */
export async function createBoardTask(fd: FormData) {
  const { ws } = await requireStaff();
  const title = String(fd.get("title") ?? "").trim();
  const ownerId = String(fd.get("assigned_to") ?? "").trim();
  const localDue = String(fd.get("due_at") ?? "").trim();
  if (!title || title.length > 240) reject("Enter a task title of up to 240 characters");
  let due_at: string | null = null;
  try { due_at = taskDueAt(localDue); }
  catch (error) { reject(error instanceof Error ? error.message : "Choose a valid due date and time"); }
  if (!await validTaskAssignee(ws.id, ownerId)) reject("Choose a staff member of this workspace");
  const { error } = await (await supabaseServer()).from("tasks").insert({
    workspace_id: ws.id, contact_id: null, title, due_at, assigned_to: ownerId || null,
  });
  if (error) reject("Could not create task. Please try again");
  revalidatePath("/tasks");
  redirect("/tasks?created=1");
}
