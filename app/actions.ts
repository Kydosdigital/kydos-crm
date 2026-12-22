"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { supabaseServer } from "@/lib/supabase/server";
import { requireStaff, requireAdmin } from "@/lib/workspace";
import { sendEmail, sendSms, toE164 } from "@/lib/messaging";
import { sendFromOutlook } from "@/lib/outlook";
import { sendFromGmail } from "@/lib/google-workspace";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { fireTrigger } from "@/lib/automation";
import { sendMetaEvent } from "@/lib/capi";
import { logActivity } from "@/lib/log";
import { validTaskAssignee } from "@/lib/task-assignee";
import { taskDueAt } from "@/lib/task-dates";

const s = (fd: FormData, k: string) => (String(fd.get(k) ?? "").trim() || null);

/**
 * Fails the action when its database write failed. A thrown action answers with an error status, so the
 * toast host shows "Something went wrong" instead of "Saved", and app/(app)/error.tsx explains that the
 * change was not made. The database message goes to the server log only.
 */
function must<T extends { error: { message?: string } | null }>(result: T): T {
  if (result.error) {
    console.error("[action] write failed:", result.error.message ?? result.error);
    throw new Error("That change could not be saved.");
  }
  return result;
}

/** True only when the contact exists inside the given workspace (KD-049). */
async function contactInWorkspace(db: Awaited<ReturnType<typeof supabaseServer>>, wsId: string, contactId: string) {
  const { data } = await db.from("contacts").select("id").eq("id", contactId).eq("workspace_id", wsId).maybeSingle();
  return !!data;
}

/**
 * Plain-English reason a message was not sent. The send helpers return short codes ("blocked", "no sender")
 * or the provider's error text; this keeps staff from seeing a success toast when nothing went out.
 */
function notSent(channel: string, error: string | undefined) {
  const what = channel === "email" || channel === "outlook" ? "email address" : channel === "messenger" || channel === "instagram" ? `${channel} identity` : "phone number";
  if (error === "blocked") return `Not sent: this contact has opted out or has no ${what}.`;
  if (error === "no sender") return `Not sent: add a ${channel === "email" ? "sending email address" : `${channel} sender`} in Settings first.`;
  return `Not sent: ${(error ?? "the provider did not accept the message").replace(/^Error:\s*/, "").slice(0, 200)}`;
}

// ───────── Auth & workspaces ─────────
export async function login(fd: FormData) {
  const db = await supabaseServer();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  if (!email || !password) redirect("/login?error=invalid");
  const { data, error } = await db.auth.signInWithPassword({ email, password });
  if (error || !data.user) {
    if (error?.code === "email_not_confirmed") redirect("/login?error=verify");
    if (error?.status === 429) redirect("/login?error=limited");
    redirect("/login?error=invalid");
  }
  const { data: member, error: memberError } = await db.from("workspace_members")
    .select("workspace_id").eq("user_id", data.user.id).limit(1);
  if (memberError || !member?.length) redirect("/onboarding");
  redirect("/contacts");
}

export async function requestLink(fd: FormData) {
  const kind = fd.get("kind") === "reset" ? "reset" : "login";
  const email = String(fd.get("email") ?? "").trim();
  if (email) await (await import("@/lib/authmail")).sendAuthLink(email, kind);
  redirect("/login?sent=1");
}
export async function requestAccess(fd: FormData) {
  const name = String(fd.get("name") ?? "").trim().slice(0, 80);
  const email = String(fd.get("email") ?? "").trim().slice(0, 120);
  if (!fd.get("website") && name && email) {
    const { data: ws } = await supabaseAdmin().from("workspaces").select("id").order("created_at").limit(1).single();
    if (ws) await (await import("@/lib/notify")).notifyOwner(ws.id, "CRM access requested", `${name} (${email}) asked for access. Approve them under Team, Invite.`);
  }
  redirect("/signup?sent=1");
}
export async function setPassword(fd: FormData) {
  const password = String(fd.get("password") ?? "");
  const confirmation = String(fd.get("confirm_password") ?? "");
  if (password.length < 10 || password.length > 128)
    redirect("/set-password?error=password");
  if (password !== confirmation)
    redirect("/set-password?error=mismatch");

  const db = await supabaseServer();
  // Recovery links establish a real Supabase session. Never update a password
  // based solely on a guessed user ID or an untrusted email form field.
  const { data: { user }, error: authError } = await db.auth.getUser();
  if (authError || !user) redirect("/login?error=invalid");

  let updateFailed = false;
  try {
    const { error } = await db.auth.updateUser({ password });
    updateFailed = Boolean(error);
  } catch {
    updateFailed = true;
  }
  // Redirect after the provider call, never inside a catch that could swallow
  // Next.js redirect's internal control-flow exception.
  if (updateFailed) redirect("/set-password?error=unavailable");

  // A verified newly registered account can reset its password without being
  // granted business access. It must land on access-pending, not a CRM tenant.
  const { data: memberships, error: membershipError } = await db.from("workspace_members")
    .select("workspace_id").eq("user_id", user.id).limit(1);
  if (membershipError || !memberships?.length) redirect("/onboarding");
  redirect("/contacts");
}

export async function logout() {
  await (await supabaseServer()).auth.signOut();
  redirect("/login");
}

export async function createWorkspace(fd: FormData) {
  // Do not let a newly registered, unassigned account create its own tenant.
  // Database-level EXECUTE grants must also be restricted before release.
  await requireAdmin();
  const db = await supabaseServer();
  const name = s(fd, "name")!;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const { data, error } = await db.rpc("create_workspace", { p_name: name, p_slug: slug });
  if (error) redirect("/settings?error=" + encodeURIComponent(error.message));
  (await cookies()).set("ws", data as string, { path: "/", maxAge: 60 * 60 * 24 * 365 });
  redirect("/settings");
}

export async function switchWorkspace(fd: FormData) {
  (await cookies()).set("ws", String(fd.get("ws")), { path: "/", maxAge: 60 * 60 * 24 * 365 });
  redirect("/contacts");
}

export async function updateSettings(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const { error } = await db
    .from("workspaces")
    .update({
      name: s(fd, "name") ?? ws.name,
      email_from: s(fd, "email_from"),
      sms_from: s(fd, "sms_from"),
      whatsapp_from: s(fd, "whatsapp_from"),
      business_address: s(fd, "business_address"),
      notify_email: s(fd, "notify_email"),
      booking_link: s(fd, "booking_link"),
      review_link: s(fd, "review_link"),
      meta_dataset_id: s(fd, "meta_dataset_id"),
      brand_color: /^#[0-9a-fA-F]{6}$/.test(s(fd, "brand_color") ?? "") ? s(fd, "brand_color") : "#0e5a48",
      logo_url: s(fd, "logo_url"),
      email_signature: s(fd, "email_signature"),
      reply_to: s(fd, "reply_to"),
      website_url: s(fd, "website_url"),
      call_number: s(fd, "call_number"),
      call_forward_number: s(fd, "call_forward_number"),
      missed_call_template: s(fd, "missed_call_template"),
      missed_call_text: s(fd, "missed_call_text"),
    })
    .eq("id", ws.id);
  if (error) redirect("/settings?error=" + encodeURIComponent("Settings were not saved. Please try again."));
  revalidatePath("/settings");
}

// ───────── Contacts ─────────
export async function createContact(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const tags = (s(fd, "tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  const { data, error } = await db
    .from("contacts")
    .insert({
      workspace_id: ws.id,
      first_name: s(fd, "first_name"),
      last_name: s(fd, "last_name"),
      email: s(fd, "email"),
      phone: toE164(s(fd, "phone")),
      company: s(fd, "company"),
      source: "manual",
      tags,
      consent_note: s(fd, "consent_note"),
    })
    .select("id")
    .single();
  if (error || !data) redirect("/contacts?error=" + encodeURIComponent(error?.message ?? "failed"));
  await fireTrigger(ws.id, data.id, { type: "contact_created" });
  for (const tag of tags) await fireTrigger(ws.id, data.id, { type: "tag_added", tag });
  redirect(`/contacts/${data.id}`);
}

export async function addTag(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("contact_id"));
  const tag = s(fd, "tag");
  if (!tag) return;
  if (!(await contactInWorkspace(db, ws.id, id))) return;
  must(await supabaseAdmin().rpc("mutate_workflow_tags",{p_workspace:ws.id,p_contact:id,p_add:[tag],p_remove:[]}));
  revalidatePath(`/contacts/${id}`);
}

export async function addNote(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("contact_id"));
  if (!(await contactInWorkspace(db, ws.id, id))) redirect("/contacts?error=" + encodeURIComponent("Contact not found"));
  const body = s(fd, "body");
  if (!body) redirect(`/contacts/${id}?error=` + encodeURIComponent("Write a note first"));
  const { error } = await db.from("notes").insert({ workspace_id: ws.id, contact_id: id, body });
  if (error) redirect(`/contacts/${id}?error=` + encodeURIComponent("The note was not saved. Please try again."));
  revalidatePath(`/contacts/${id}`);
}

export async function addTask(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("contact_id"));
  if (!(await contactInWorkspace(db, ws.id, id))) return;
  const title = s(fd, "title");
  if (!title || title.length > 240) redirect(`/contacts/${id}?error=` + encodeURIComponent("Enter a task title of up to 240 characters"));
  let due_at: string | null;
  try { due_at = taskDueAt(s(fd, "due_at") ?? ""); }
  catch (error) {
    redirect(`/contacts/${id}?error=` + encodeURIComponent(error instanceof Error ? error.message : "Choose a valid due date and time"));
  }
  const { error } = await db.from("tasks").insert({ workspace_id: ws.id, contact_id: id, title, due_at });
  if (error) redirect(`/contacts/${id}?error=` + encodeURIComponent("Could not create task. Please try again"));
  revalidatePath(`/contacts/${id}`);
}

export async function toggleTask(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  must(await db.from("tasks").update({ done: fd.get("done") === "true" }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath(`/contacts/${String(fd.get("contact_id"))}`);
}

// ───────── Messaging ─────────
const CHANNELS = ["sms", "email", "whatsapp", "outlook", "gmail", "messenger", "instagram"] as const;
export async function sendMessage(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("contact_id"));
  // Failures go back to the screen the message was written on, so the "Message sent" toast never shows for a failed send.
  const back = fd.get("back") === "inbox" ? `/inbox?c=${encodeURIComponent(id)}&` : `/contacts/${encodeURIComponent(id)}?`;
  const channel = String(fd.get("channel")) as (typeof CHANNELS)[number];
  if (!CHANNELS.includes(channel)) redirect(`${back}error=` + encodeURIComponent("Choose a channel to send on"));
  const body = s(fd, "body");
  if (!body) redirect(`${back}error=` + encodeURIComponent("Write a message first"));
  const { data: c } = await db.from("contacts").select("*").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!c) redirect("/contacts?error=" + encodeURIComponent("Contact not found"));
  let r: { ok: boolean; error?: string };
  if (channel === "gmail") {
    const subject = s(fd, "subject") ?? `Message from ${ws.name}`;
    const message = subject.length > 998 || body.length > 100_000
      ? "length"
      : await sendFromGmail(ws.id, c, subject, body);
    if (message !== "sent") {
      const errors = {
        length: "Shorten the Gmail subject or message and try again.",
        recipient: "This contact needs a valid email address and must be eligible for email.",
        unavailable: "Gmail is unavailable. Check the workspace mailbox connection.",
        rejected: "Gmail declined the send. Check the connected mailbox.",
        unknown: "Gmail delivery could not be confirmed. Check Sent mail before trying again.",
        unlogged: "Gmail accepted the message, but the CRM could not update its inbox record.",
      };
      redirect(`${back}error=` + encodeURIComponent(errors[message]));
    }
    r = { ok: true };
  }
  else if (channel === "outlook") r = await sendFromOutlook(ws, c, s(fd, "subject") ?? `Message from ${ws.name}`, body);
  else if (channel === "email") r = await sendEmail(ws, c, s(fd, "subject") ?? `Message from ${ws.name}`, body);
  else if (channel === "messenger" || channel === "instagram") r = await (await import("@/lib/social")).sendSocialDM(ws.id, c, channel, body);
  else r = await sendSms(ws, c, body, channel);
  if (!r.ok) {
    await logActivity(ws.id, "user", `${channel} not sent`, "contact", id, r.error?.slice(0, 120));
    revalidatePath(`/contacts/${id}`);
    revalidatePath("/inbox");
    redirect(`${back}error=` + encodeURIComponent(notSent(channel, r.error)));
  }
  await logActivity(ws.id, "user", `sent ${channel}`, "contact", id);
  revalidatePath(`/contacts/${id}`);
  revalidatePath("/inbox");
}

// ───────── Pipeline ─────────
export async function createOpportunity(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data: stage } = await db.from("stages").select("id,pipeline_id").eq("id", String(fd.get("stage_id"))).eq("workspace_id", ws.id).maybeSingle();
  if (!stage) return;
  if (!(await contactInWorkspace(db, ws.id, String(fd.get("contact_id"))))) return;
  must(await db.from("opportunities").insert({
    workspace_id: ws.id,
    contact_id: String(fd.get("contact_id")),
    pipeline_id: stage.pipeline_id,
    stage_id: stage.id,
    title: s(fd, "title") ?? "New opportunity",
    value: Number(fd.get("value") ?? 0) || 0,
  }));
  revalidatePath("/pipeline");
}

export async function createPipeline(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const name = s(fd, "name");
  if (!name) redirect("/pipeline?error=" + encodeURIComponent("Give the pipeline a name."));
  const names = String(fd.get("stages") ?? "").split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  const open = names.filter((x) => !["won", "lost"].includes(x.toLowerCase()));
  const all = [...(open.length ? open : ["New", "Contacted", "Proposal"]), "Won", "Lost"];
  const { data: p } = await db.from("pipelines").insert({ workspace_id: ws.id, name }).select("id").single();
  if (!p) redirect("/pipeline?error=" + encodeURIComponent("Could not create the pipeline."));
  must(await db.from("stages").insert(all.map((n, i) => ({ workspace_id: ws.id, pipeline_id: p.id, name: n, position: i }))));
  await logActivity(ws.id, "user", `created pipeline ${name}`, "pipeline", p.id);
  revalidatePath("/pipeline");
  redirect("/pipeline?p=" + p.id);
}

export async function deletePipeline(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const id = String(fd.get("id"));
  const { count } = await db.from("opportunities").select("id", { count: "exact", head: true }).eq("pipeline_id", id).eq("workspace_id", ws.id);
  if ((count ?? 0) > 0) redirect("/pipeline?p=" + id + "&error=" + encodeURIComponent("Move or delete this pipeline's opportunities first."));
  const { count: total } = await db.from("pipelines").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id);
  if ((total ?? 0) <= 1) redirect("/pipeline?error=" + encodeURIComponent("You need at least one pipeline."));
  must(await db.from("pipelines").delete().eq("id", id).eq("workspace_id", ws.id));
  revalidatePath("/pipeline");
  redirect("/pipeline");
}

export async function moveOpportunity(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const stageId = String(fd.get("stage_id"));
  const oppId = String(fd.get("id"));
  // Both the stage and the deal must belong to the active workspace, so a deal can never point at another business's stage
  // and triggers never fire for another business's contact.
  const { data: stage } = await db.from("stages").select("name,pipeline_id").eq("id", stageId).eq("workspace_id", ws.id).maybeSingle();
  if (!stage) return;
  const status = stage.name === "Won" ? "won" : stage.name === "Lost" ? "lost" : "open";
  const { data: opp } = must(await db.from("opportunities").update({ stage_id: stageId, pipeline_id: stage.pipeline_id, status, closed_at: status === "open" ? null : new Date().toISOString() }).eq("id", oppId).eq("workspace_id", ws.id).select("contact_id,value").maybeSingle());
  if (opp) {
    await fireTrigger(ws.id, opp.contact_id, { type: "stage_changed", stage_id: stageId });
    if (status === "won" || status === "lost") await fireTrigger(ws.id, opp.contact_id, { type: status === "won" ? "deal_won" : "deal_lost" });
    if (status === "won") await sendMetaEvent(ws.id, opp.contact_id, "Purchase", Number(opp.value) || undefined);
    await logActivity(ws.id, "user", `moved deal to ${stage.name}`, "opportunity", oppId);
  }
  revalidatePath("/pipeline");
}

// ───────── Automations ─────────
// Steps are entered one per line: "send_email: Subject | Body", "wait: 48", "send_sms: Body",
// "add_tag: name", "create_task: title", "stop_if_replied"
export async function createAutomation(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const { parseSteps, triggerConfig, workflowSettings } = await import("@/lib/automationSteps");
  const triggerType = String(fd.get("trigger_type"));
  const { data: a } = await db
    .from("automations")
    .insert({ workspace_id: ws.id, name: s(fd, "name")!, trigger_type: triggerType, trigger_config: {...triggerConfig(triggerType, s(fd, "trigger_value")),...workflowSettings(fd)}, active: false })
    .select("id")
    .single();
  if (!a) redirect("/automations?error=" + encodeURIComponent("The automation was not created. Give it a name and a trigger, then try again."));
  const steps = parseSteps(String(fd.get("steps") ?? "")).map((st, position) => ({ automation_id: a.id, workspace_id: ws.id, position, ...st }));
  if (steps.length) {
    const { error } = await db.from("automation_steps").insert(steps);
    if (error) redirect(`/automations/${a.id}?error=` + encodeURIComponent("The automation was created but its steps were not saved. Check them here and save again."));
  }
  revalidatePath("/automations");
}

/** Creates a paused automation from a ready-made preset. */
export async function createFromPreset(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const { PRESETS } = await import("@/lib/automationPresets");
  const { parseSteps, triggerConfig } = await import("@/lib/automationSteps");
  const pr = PRESETS.find((x) => x.key === String(fd.get("key")));
  if (!pr) return;
  const { data: a } = must(await db.from("automations").insert({ workspace_id: ws.id, name: pr.name, trigger_type: pr.trigger_type, trigger_config: triggerConfig(pr.trigger_type, pr.trigger_value), active: false }).select("id").single());
  if (!a) return;
  const steps = parseSteps(pr.steps).map((st, position) => ({ automation_id: a.id, workspace_id: ws.id, position, ...st }));
  if (steps.length) must(await db.from("automation_steps").insert(steps));
  redirect(`/automations/${a.id}`);
}

/** Edits an automation in place: name, trigger and the whole step list. Contacts already mid-run carry on at their current step number. */
export async function updateAutomation(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const { parseSteps, triggerConfig, workflowSettings } = await import("@/lib/automationSteps");
  const id = String(fd.get("id"));
  const triggerType = String(fd.get("trigger_type"));
  const {data:current}=must(await db.from("automations").select("active").eq("id",id).eq("workspace_id",ws.id).maybeSingle());
  if(!current || current.active) redirect(`/automations/${id}?error=`+encodeURIComponent("Pause the automation before editing it."));
  const {count:running,error:runError}=await db.from("automation_runs").select("id",{count:"exact",head:true}).eq("workspace_id",ws.id).eq("automation_id",id).eq("status","active");
  if(runError||running===null||running>0)redirect(`/automations/${id}?error=`+encodeURIComponent("Active runs must finish or be reconciled before changing workflow steps."));
  const { error } = await db.from("automations").update({ name: s(fd, "name")!, trigger_type: triggerType, trigger_config: {...triggerConfig(triggerType, s(fd, "trigger_value")),...workflowSettings(fd)} }).eq("id", id).eq("workspace_id", ws.id);
  if (error) redirect(`/automations/${id}?error=` + encodeURIComponent(error.message));
  const steps = parseSteps(String(fd.get("steps") ?? "")).map((st, position) => ({ automation_id: id, workspace_id: ws.id, position, ...st }));
  must(await db.from("automation_steps").delete().eq("automation_id", id).eq("workspace_id", ws.id));
  if (steps.length) {
    const { error: e2 } = await db.from("automation_steps").insert(steps);
    if (e2) redirect(`/automations/${id}?error=` + encodeURIComponent(e2.message));
  }
  await logActivity(ws.id, "user", "edited automation", "automation", id);
  revalidatePath("/automations");
  redirect("/automations?saved=1");
}
export async function deleteAutomation(fd: FormData) {
  const { ws } = await requireAdmin();
  const id = String(fd.get("id"));
  must(await (await supabaseServer()).from("automations").delete().eq("id", id).eq("workspace_id", ws.id));
  await logActivity(ws.id, "user", "deleted automation", "automation", id);
  redirect("/automations");
}
export async function duplicateAutomation(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const id = String(fd.get("id"));
  const { data: a } = await db.from("automations").select("*").eq("id", id).eq("workspace_id", ws.id).single();
  if (!a) return;
  const { data: n } = must(await db.from("automations").insert({ workspace_id: ws.id, name: `${a.name} (copy)`, trigger_type: a.trigger_type, trigger_config: a.trigger_config, active: false }).select("id").single());
  const { data: st } = await db.from("automation_steps").select("*").eq("automation_id", id).order("position");
  if (n && st?.length) must(await db.from("automation_steps").insert(st.map((x) => ({ automation_id: n.id, workspace_id: ws.id, position: x.position, type: x.type, config: x.config }))));
  revalidatePath("/automations");
}

export async function toggleAutomation(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const id=String(fd.get("id")),active=fd.get("active")==="true";
  if(active){
    const {data:steps,error}=await db.from("automation_steps").select("id").eq("workspace_id",ws.id).eq("automation_id",id).limit(1);
    if(error||!steps?.length)redirect("/automations?error="+encodeURIComponent("Add workflow steps before activating."));
  }
  must(await db.from("automations").update({ active }).eq("id", id).eq("workspace_id", ws.id));
  revalidatePath("/automations");
}

// ───────── Contact edit, delete, merge ─────────
export async function updateContact(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("contact_id"));
  const tags = Array.from(new Set((s(fd, "tags") ?? "").split(",").map((t) => t.trim()).filter(Boolean)));
  const {data:before,error:beforeError}=await db.from("contacts").select("tags").eq("workspace_id",ws.id).eq("id",id).maybeSingle();
  if(beforeError||!before)redirect("/contacts?error=Contact not found");
  const { error } = await db.from("contacts").update({
    first_name: s(fd, "first_name"), last_name: s(fd, "last_name"), email: s(fd, "email"),
    phone: toE164(s(fd, "phone")), company: s(fd, "company"), consent_note: s(fd, "consent_note"),
    email_opt_out: fd.get("email_opt_out") === "on", sms_opt_out: fd.get("sms_opt_out") === "on", whatsapp_opt_out:fd.get("whatsapp_opt_out")==="on",
  }).eq("id", id).eq("workspace_id", ws.id);
  if (error) redirect(`/contacts/${id}?error=` + encodeURIComponent(error.message));
  const old:string[]=before.tags??[];
  const tagResult=await supabaseAdmin().rpc("mutate_workflow_tags",{p_workspace:ws.id,p_contact:id,p_add:tags.filter(t=>!old.includes(t)),p_remove:old.filter(t=>!tags.includes(t))});
  if(tagResult.error)redirect(`/contacts/${id}?error=`+encodeURIComponent("Contact details saved, but tag changes were not committed. Review before retrying."));
  redirect(`/contacts/${id}`);
}

export async function deleteContact(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  must(await db.from("contacts").delete().eq("id", String(fd.get("contact_id"))).eq("workspace_id", ws.id));
  redirect("/contacts");
}

/** Merges another contact (found by email) into this one, then deletes the other. */
export async function mergeContact(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const keepId = String(fd.get("contact_id"));
  const email = s(fd, "other_email");
  if (!email) redirect(`/contacts/${keepId}?error=Enter the email of the duplicate`);
  const { data: other } = await db.from("contacts").select("*").eq("workspace_id", ws.id).ilike("email", email!).maybeSingle();
  const { data: keep } = await db.from("contacts").select("*").eq("id", keepId).eq("workspace_id", ws.id).single();
  if (!other || !keep || other.id === keep.id) redirect(`/contacts/${keepId}?error=Duplicate not found`);
  const admin = supabaseAdmin();
  // Preserve the most restrictive policy before reparenting or deleting a duplicate.
  if(other.marketing_suppressed||other.marketing_test_contact)must(await admin.from("contacts").update({...(other.marketing_suppressed?{marketing_suppressed:true}:{}),...(other.marketing_test_contact?{marketing_test_contact:true}:{})}).eq("id",keep.id).eq("workspace_id",ws.id));
  for (const t of ["messages", "notes", "tasks", "opportunities", "automation_runs"]) {
    must(await admin.from(t).update({ contact_id: keep.id }).eq("contact_id", other.id).eq("workspace_id", ws.id));
  }
  must(await admin.from("contacts").delete().eq("id", other.id).eq("workspace_id", ws.id));
  must(await admin.from("contacts").update({
    email: keep.email ?? other.email, phone: keep.phone ?? other.phone, company: keep.company ?? other.company,
    first_name: keep.first_name ?? other.first_name, last_name: keep.last_name ?? other.last_name,
    tags: Array.from(new Set([...(keep.tags ?? []), ...(other.tags ?? [])])),
    email_opt_out: keep.email_opt_out || other.email_opt_out, sms_opt_out: keep.sms_opt_out || other.sms_opt_out, whatsapp_opt_out:(keep.whatsapp_opt_out??keep.sms_opt_out)||(other.whatsapp_opt_out??other.sms_opt_out),
    consent_note: keep.consent_note ?? other.consent_note,
  }).eq("id", keep.id).eq("workspace_id", ws.id));
  redirect(`/contacts/${keep.id}`);
}

// ───────── Bulk campaigns (email, SMS, WhatsApp) ─────────
export async function sendBroadcast(fd:FormData){
 const {ws}=await requireStaff();const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 if(userError||!user.user)redirect("/broadcast?error=Sign%20in%20again");
 const channel=String(fd.get("channel")??"email");const tag=s(fd,"tag"),listId=s(fd,"list");
 const back=`/broadcast?${listId?`list=${encodeURIComponent(listId)}`:`tag=${encodeURIComponent(tag??"")}`}&channel=${encodeURIComponent(channel)}`;
 if(!["email","sms","whatsapp"].includes(channel)||Boolean(tag)===Boolean(listId)||fd.get("confirm")!=="on")redirect(`${back}&error=Choose%20one%20audience%20and%20confirm%20consent`);
 const sendAt=s(fd,"send_at");let due:string|null=null;
 if(sendAt){const d=new Date(new Date(sendAt+"Z").getTime()-londonOffsetMs(sendAt));if(!Number.isFinite(d.getTime())||d.getTime()<=Date.now())redirect(`${back}&error=Choose%20a%20future%20schedule`);due=d.toISOString();}
 const {data,error}=await supabaseAdmin().rpc("save_marketing_campaign_draft",{p_workspace:ws.id,p_key:String(fd.get("request_key")??""),p_actor:user.user.id,p_channel:channel,p_tag:tag,p_list:listId,p_subject:s(fd,"subject"),p_body:s(fd,"body"),p_template:s(fd,"wa_template"),p_language:s(fd,"wa_lang")??"en_GB",p_due:due});
 if(error||!data)redirect(`${back}&error=Draft%20could%20not%20be%20saved`);
 redirect("/broadcast?draft_saved=1");
}
export async function transitionMarketingCampaign(fd:FormData){
 const {ws}=await requireAdmin();const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 if(userError||!user.user)redirect("/broadcast?error=Sign%20in%20again");
 const id=String(fd.get("id")??""),action=String(fd.get("action")??"");
 const {data:seriesMember,error:seriesError}=await supabaseAdmin().from("marketing_campaign_drafts").select("series_id").eq("workspace_id",ws.id).eq("id",id).maybeSingle();
 if(seriesError||seriesMember?.series_id)redirect("/broadcast?error=Manage%20this%20occurrence%20through%20its%20series");
 const {data,error}=await supabaseAdmin().rpc("transition_marketing_campaign_draft",{p_workspace:ws.id,p_draft:id,p_actor:user.user.id,p_action:action});
 if(error||data!==true)redirect("/broadcast?error=Campaign%20status%20could%20not%20be%20changed%20or%20the%20audience%20changed");
 redirect("/broadcast");
}
export async function releaseMarketingCampaign(fd:FormData){
 const {ws}=await requireAdmin();const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 if(userError||!user.user||fd.get("release_confirm")!=="on")redirect("/broadcast?error=Explicit%20release%20confirmation%20required");
 const id=String(fd.get("id")??"");const admin=supabaseAdmin();
 const {data:d,error}=await admin.from("marketing_campaign_drafts").select("channel,source_tag,list_id,status,series_id").eq("workspace_id",ws.id).eq("id",id).maybeSingle();
 if(error||!d||d.series_id||!["approved","released"].includes(d.status))redirect("/broadcast?error=Approve%20the%20draft%20first");
 const pilot=await import("@/lib/emailCampaignPilot");
 if(d.channel==="email"&&pilot.emailPilotConfigured(ws.id)&&!pilot.emailPilotEnabled(ws.id))redirect("/broadcast?error=Email%20dispatch%20is%20paused");
 const wa=await import("@/lib/whatsappCampaignQueue");
 if(d.channel==="whatsapp"&&wa.whatsappQueueConfigured(ws.id)&&!wa.whatsappQueueEnabled(ws.id))redirect("/broadcast?error=WhatsApp%20dispatch%20is%20paused");
 const delivery=d.channel==="email"&&pilot.emailPilotEnabled(ws.id)?"pilot":d.channel==="whatsapp"&&wa.whatsappQueueEnabled(ws.id)?"whatsapp_queue":"legacy";
 if(d.status!=="released"&&delivery==="legacy"){
  const {audience,CAP}=await import("@/lib/campaign");const channel=d.channel as "email"|"sms"|"whatsapp";
  let total:number;try{total=(await audience(ws.id,{tag:d.source_tag,listId:d.list_id},channel)).total;}catch{redirect("/broadcast?error=Audience%20could%20not%20be%20verified");}
  if(total<1||total>CAP[channel])redirect("/broadcast?error=Audience%20is%20empty%20or%20exceeds%20the%20current%20safe%20limit");
 }
 const {data:released,error:releaseError}=delivery==="whatsapp_queue"
 ?await admin.rpc("release_whatsapp_campaign",{p_workspace:ws.id,p_draft:id,p_actor:user.user.id})
 :await admin.rpc("release_marketing_campaign_draft",{p_workspace:ws.id,p_draft:id,p_actor:user.user.id,p_delivery:delivery});
 if(releaseError||!released)redirect("/broadcast?error=Campaign%20release%20failed%20or%20the%20audience%20changed");
 redirect("/broadcast?queued=1");
}

export async function cancelQueuedEmailCampaign(fd: FormData) {
  const {ws}=await requireStaff();
  const {cancelEmailPilot}=await import("@/lib/emailCampaignPilot");
  try { await cancelEmailPilot(ws.id,String(fd.get("id") ?? "")); }
  catch { redirect("/broadcast?error=Campaign could not be cancelled"); }
  revalidatePath("/broadcast");
}

export async function cancelQueuedWhatsAppCampaign(fd:FormData){
 const {ws}=await requireAdmin();const {data,error}=await supabaseAdmin().rpc("cancel_whatsapp_campaign",{p_workspace:ws.id,p_batch:String(fd.get("id")??"")});
 if(error||data!==true)redirect("/broadcast?error=WhatsApp%20campaign%20could%20not%20be%20cancelled");
 revalidatePath("/broadcast");
}

/** A protected test contact only; no audience lookup, campaign release or automatic retry. */
export async function testMarketingCampaign(fd:FormData){
 const {ws}=await requireAdmin();const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 if(userError||!user.user||fd.get("test_confirm")!=="on")redirect("/broadcast?error=Explicit%20test%20send%20confirmation%20required");
 const db=supabaseAdmin();const {data:claim,error}=await db.rpc("claim_marketing_campaign_test",{p_workspace:ws.id,p_draft:String(fd.get("id")??""),p_contact:String(fd.get("test_contact")??""),p_actor:user.user.id,p_key:String(fd.get("test_key")??"")});
 if(error||!claim?.id||!claim.contact||!claim.draft)redirect("/broadcast?error=Test%20send%20blocked%20or%20already%20attempted");
 let accepted=false;
 try{const {deliver}=await import("@/lib/campaign");accepted=(await deliver(ws,claim.contact,claim.draft,"test",{draftId:claim.draft.id,testAttemptId:claim.id})).ok;}catch{console.error("Test dispatch not confirmed",claim.id);}
 const result=await db.rpc("finish_marketing_campaign_test",{p_workspace:ws.id,p_attempt:claim.id,p_actor:user.user.id,p_accepted:accepted});
 if(result.error||result.data!==true||!accepted)redirect("/broadcast?error=Test%20send%20not%20confirmed.%20Review%20the%20message%20record%20before%20retrying.");
 redirect("/broadcast?test_accepted=1");
}

/** Offset of Europe/London from UTC at a given local datetime-local string (handles BST). */
function londonOffsetMs(local: string) {
  const asUtc = new Date(local + "Z");
  const london = new Date(asUtc.toLocaleString("en-US", { timeZone: "Europe/London" }));
  const utc = new Date(asUtc.toLocaleString("en-US", { timeZone: "UTC" }));
  return london.getTime() - utc.getTime();
}
export async function cancelScheduled(fd: FormData) {
  const { ws } = await requireStaff();
  must(await supabaseAdmin().from("scheduled_sends").update({ status: "cancelled" }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).eq("status", "scheduled"));
  revalidatePath("/broadcast");
}

// ───────── Templates ─────────
export async function saveTemplate(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { error } = await db.from("email_templates").insert({ workspace_id: ws.id, name: s(fd, "name")!, subject: s(fd, "subject")!, body: s(fd, "body")! });
  if (error) redirect("/templates?error=" + encodeURIComponent("The template was not saved. A name, subject and body are all required."));
  revalidatePath("/templates");
}
export async function deleteTemplate(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  must(await db.from("email_templates").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/templates");
}

// ───────── CSV import ─────────
export async function previewContactImport(fd:FormData):Promise<import("@/lib/contactImportReview").ImportReview>{
 const {ws}=await requireStaff();
 const empty={created:0,merged:0,skipped:0,issues:[],emailConsent:0,whatsappConsent:0};
 try{
  const {prepareReviewedImport,importReviewToken}=await import("@/lib/contactImportReview");
  const plan=await prepareReviewedImport(ws.id,fd);
  if(plan.issues.length)return {...empty,issues:plan.issues,emailConsent:plan.emailConsent,whatsappConsent:plan.whatsappConsent};
  const {data,error}=await supabaseAdmin().rpc("inspect_contact_import",{p_workspace:ws.id,p_rows:plan.prepared});
  if(error||!data||!Array.isArray(data.issues))throw new Error("Identity preview unavailable.");
  return {...data,emailConsent:plan.emailConsent,whatsappConsent:plan.whatsappConsent,...(data.issues.length?{}:{token:importReviewToken(ws.id,plan.prepared)})};
 }catch(e){return {...empty,error:e instanceof Error?e.message:"Import preview unavailable."};}
}
export async function importContacts(fd:FormData){
 const {ws}=await requireStaff();
 let result:{created:number;merged:number;skipped:number};
 try{
  const {prepareReviewedImport,validImportReviewToken}=await import("@/lib/contactImportReview");
  const plan=await prepareReviewedImport(ws.id,fd);
  if(plan.issues.length||!validImportReviewToken(ws.id,plan.prepared,String(fd.get("preview_token")??"")))throw new Error("Review this exact file and settings before importing.");
  const {data,error}=await supabaseAdmin().rpc("commit_reviewed_contact_import",{p_workspace:ws.id,p_rows:plan.prepared});
  if(error||!data||!Number.isInteger(data.created)||!Number.isInteger(data.merged)||!Number.isInteger(data.skipped))throw new Error("Import could not be committed. No partial import is reported; review again.");
  result=data;
 }catch(e){redirect("/contacts/import?error="+encodeURIComponent(e instanceof Error?e.message:"Import unavailable."));}
 redirect(`/contacts/import?done=${result.created}&merged=${result.merged}&skipped=${result.skipped}&failed=0`);
}

// ───────── Knowledge base and agent ─────────
import { sendDraft, draftFor, agentAvailable } from "@/lib/agent";
import { loadEngagement, analyse } from "@/lib/engagement";

export async function saveKnowledge(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = s(fd, "id");
  const row = { workspace_id: ws.id, kind: String(fd.get("kind")), title: s(fd, "title") ?? "Untitled", body: s(fd, "body") ?? "" };
  const { error } = id ? await db.from("knowledge_items").update(row).eq("id", id).eq("workspace_id", ws.id) : await db.from("knowledge_items").insert(row);
  if (error) redirect("/knowledge?error=" + encodeURIComponent("The knowledge item was not saved. Please try again."));
  revalidatePath("/knowledge");
}
export async function deleteKnowledge(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("knowledge_items").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/knowledge");
}
export async function toggleKnowledge(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("knowledge_items").update({ active: fd.get("active") === "true" }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/knowledge");
}

export async function createDraft(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const body = s(fd, "body");
  if (!body) return;
  if (!(await contactInWorkspace(db, ws.id, String(fd.get("contact_id"))))) return;
  must(await db.from("agent_drafts").insert({
    workspace_id: ws.id, contact_id: String(fd.get("contact_id")), channel: String(fd.get("channel")), subject: s(fd, "subject"), body,
    state: s(fd, "state"), tactic: s(fd, "tactic"), source: "manual", status: "pending",
  }));
  revalidatePath("/agent");
}
export async function editDraft(fd: FormData) {
  const { ws } = await requireStaff();
  must(await supabaseAdmin().from("agent_drafts").update({ subject: s(fd, "subject"), body: s(fd, "body") ?? "" }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).eq("status", "pending"));
  revalidatePath("/agent");
}
export async function approveDraft(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("id"));
  const { data: d } = await db.from("agent_drafts").select("id,channel").eq("id", id).eq("workspace_id", ws.id).maybeSingle();
  if (!d) redirect("/agent?error=" + encodeURIComponent("Draft not found"));
  const body=s(fd,"body");
  if (!body) redirect("/agent?error=Message body is required");
  const r = await sendDraft(ws as never, id,{edits:{subject:s(fd,"subject"),body}});
  revalidatePath("/agent");
  if (!r.ok) redirect("/agent?error=" + encodeURIComponent(r.error));
}
export async function rejectDraft(fd: FormData) {
  const { ws } = await requireStaff();
  must(await supabaseAdmin().from("agent_drafts").update({ status: "rejected", decided_at: new Date().toISOString() }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).eq("status","pending"));
  revalidatePath("/agent");
}
export async function setAgentMode(fd: FormData) {
  const { ws } = await requireAdmin();
  must(await (await supabaseServer()).from("workspaces").update({ agent_mode: String(fd.get("mode")) }).eq("id", ws.id));
  revalidatePath("/agent");
}
export async function askAgentToDraft(fd: FormData) {
  const { ws } = await requireStaff();
  if (!agentAvailable()) return;
  const { msgs, events, contacts } = await loadEngagement(ws.id, 60);
  const row = analyse(msgs, events, contacts).rows.find((r) => r.contact.id === String(fd.get("contact_id")));
  if (row) await draftFor(ws as never, row.contact.id, row.state);
  revalidatePath("/agent");
}


// ───────── Custom fields, smart lists, bookings ─────────
export async function saveField(fd: FormData) {
  const { ws } = await requireAdmin();
  const label = s(fd, "label");
  if (!label) return;
  const key = (s(fd, "key") ?? label).toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  const options = (s(fd, "options") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  must(await (await supabaseServer()).from("custom_fields").upsert({ workspace_id: ws.id, key, label, type: String(fd.get("type") ?? "text"), options }, { onConflict: "workspace_id,key" }));
  revalidatePath("/lists");
}
export async function deleteField(fd: FormData) {
  const { ws } = await requireAdmin();
  must(await (await supabaseServer()).from("custom_fields").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/lists");
}
export async function saveCustomValues(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("contact_id"));
  const { data: fields } = await db.from("custom_fields").select("key").eq("workspace_id", ws.id);
  const custom: Record<string, string> = {};
  for (const f of fields ?? []) { const v = s(fd, `cf_${f.key}`); if (v) custom[f.key] = v; }
  must(await db.from("contacts").update({ custom }).eq("id", id).eq("workspace_id", ws.id));
  revalidatePath(`/contacts/${id}`);
}
export async function saveList(fd: FormData) {
  const { ws } = await requireStaff();
  const split = (k: string) => (s(fd, k) ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const filter = {
    tags_any: split("tags_any"), tags_all: split("tags_all"), tags_none: split("tags_none"),
    source: s(fd, "source") ?? undefined, state: s(fd, "state") ?? undefined,
    has_email: fd.get("has_email") === "on", has_phone: fd.get("has_phone") === "on",
    created_within_days: Number(fd.get("created_within_days")) || undefined,
    field: s(fd, "field") ?? undefined, q: s(fd, "q") ?? undefined,
  };
  must(await (await supabaseServer()).from("smart_lists").insert({ workspace_id: ws.id, name: s(fd, "name") ?? "List", filter }));
  revalidatePath("/lists");
}
export async function deleteList(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("smart_lists").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/lists");
}
export async function enrolList(fd: FormData) {
  const {enrolAutomationOnce}=await import("@/lib/automationEnrolment");
  const { ws } = await requireStaff();
  const { matchList } = await import("@/lib/lists");
  const db = await supabaseServer();
  const { data: l } = must(await db.from("smart_lists").select("*").eq("id", String(fd.get("list_id"))).eq("workspace_id", ws.id).single());
  const autoId = String(fd.get("automation_id"));
  if (!l || !autoId) throw new Error("List or automation not found.");
  const admin = supabaseAdmin();
  // The admin client bypasses RLS, so confirm the automation belongs to this workspace before enrolling anyone.
  const { data: auto } = must(await admin.from("automations").select("id").eq("id", autoId).eq("workspace_id", ws.id).eq("active", true).maybeSingle());
  if (!auto) throw new Error("Active automation not found.");
  const people = await matchList(ws.id, l.filter, {requireComplete:true});
  if (people.length > 500) throw new Error("List exceeds the 500-contact enrolment limit. No contacts were enrolled.");
  let n = 0;
  for (const c of people) {
    if ((await enrolAutomationOnce(ws.id,autoId,c.id)).created) n++;
  }
  redirect(`/lists?enrolled=${n}`);
}
export async function setBookingOutcome(fd: FormData) {
  const { ws } = await requireStaff();
  const id = String(fd.get("booking_id"));
  must(await (await supabaseServer()).from("bookings").update({ status: String(fd.get("status")) }).eq("id", id).eq("workspace_id", ws.id));
  revalidatePath(`/contacts/${String(fd.get("contact_id"))}`);
}

// ───────── Hosted forms ─────────
const parseFieldLines = (txt: string) =>
  txt.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
    const [key, label, type, req] = l.split("|").map((x) => x.trim());
    return { key: key.toLowerCase().replace(/[^a-z0-9_]/g, "_"), label: label || key, type: ["text", "email", "tel", "textarea", "number", "date"].includes(type) ? type : "text", required: /^(r|req|required|yes|true)/i.test(req ?? "") };
  });

export async function saveForm(fd: FormData) {
  const { ws } = await requireAdmin();
  const slug = (s(fd, "slug") ?? "contact").toLowerCase().replace(/[^a-z0-9-]/g, "-");
  const fields = parseFieldLines(String(fd.get("fields") ?? ""));
  if (!fields.some((f) => f.key === "email" || f.key === "phone")) redirect("/forms?error=Include an email or phone field");
  const row = {
    workspace_id: ws.id, slug, name: s(fd, "name") ?? slug, headline: s(fd, "headline") ?? "Get in touch", intro: s(fd, "intro"),
    button_text: s(fd, "button_text") ?? "Send", success_message: s(fd, "success_message") ?? "Thanks, we will be in touch shortly.",
    consent_text: s(fd, "consent_text") ?? "I agree to be contacted by email and WhatsApp about my enquiry.",
    tags: (s(fd, "tags") ?? "").split(",").map((x) => x.trim()).filter(Boolean), fields,
    exit_intent: fd.get("exit_intent") === "on", popup_delay_seconds: Number(fd.get("popup_delay_seconds")) || 0, active: true,
  };
  must(await (await supabaseServer()).from("hosted_forms").upsert(row, { onConflict: "workspace_id,slug" }));
  await logActivity(ws.id, "user", "saved form", "form", slug);
  revalidatePath("/forms");
}
export async function toggleForm(fd: FormData) {
  const { ws } = await requireAdmin();
  must(await (await supabaseServer()).from("hosted_forms").update({ active: fd.get("active") === "1" }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/forms");
}
export async function deleteForm(fd: FormData) {
  const { ws } = await requireAdmin();
  must(await (await supabaseServer()).from("hosted_forms").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/forms");
}

// ───────── Calls ─────────
export async function callContact(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const id = String(fd.get("contact_id"));
  const { data: c } = await db.from("contacts").select("id,phone").eq("id", id).eq("workspace_id", ws.id).single();
  let msg = "Call started: your phone will ring first";
  if (!c) msg = "Contact not found";
  else {
    const { startCall } = await import("@/lib/calls");
    const r = await startCall(ws, c).catch((e) => ({ ok: false as const, error: String(e) }));
    if (!r.ok) msg = r.error;
  }
  redirect(`/contacts/${id}?msg=${encodeURIComponent(msg)}`);
}

// ───────── Team ─────────
export async function inviteMember(fd: FormData) {
  const { ws } = await requireAdmin();
  const email = (s(fd, "email") ?? "").toLowerCase();
  const role = fd.get("role") === "admin" ? "admin" : fd.get("role") === "client" ? "client" : "member";
  if (!email) redirect("/team?error=Enter an email");
  const admin = supabaseAdmin();
  const sent = await (await import("@/lib/authmail")).sendAuthLink(email, "invite", ws.id);
  const userId = sent.ok ? sent.userId : undefined;
  if (!userId) redirect("/team?error=" + encodeURIComponent(sent.ok ? "Could not invite that email" : sent.error));
  // Re-sending an invitation must never silently change an existing user's
  // role, especially an owner. Role edits require their own authorised action.
  const { error: membershipError } = await admin.from("workspace_members").upsert(
    { workspace_id: ws.id, user_id: userId, role },
    { onConflict: "workspace_id,user_id", ignoreDuplicates: true },
  );
  if (membershipError) redirect("/team?error=" + encodeURIComponent("Could not add this person to the team. Please try again."));
  await logActivity(ws.id, "user", `invited ${email}`, "team");
  redirect("/team?done=1");
}
export async function removeMember(fd: FormData) {
  const { ws } = await requireAdmin();
  const uid = String(fd.get("user_id"));
  must(await supabaseAdmin().from("workspace_members").delete().eq("workspace_id", ws.id).eq("user_id", uid).neq("role", "owner"));
  await logActivity(ws.id, "user", "removed team member", "team", uid);
  revalidatePath("/team");
}
export async function assignContact(fd: FormData) {
  const { ws } = await requireStaff();
  const id = String(fd.get("contact_id"));
  must(await (await supabaseServer()).from("contacts").update({ owner_id: String(fd.get("owner_id")) || null }).eq("id", id).eq("workspace_id", ws.id));
  revalidatePath(`/contacts/${id}`);
}

// ───────── Snippets ─────────
export async function saveSnippet(fd: FormData) {
  const { ws } = await requireStaff();
  const { error } = await (await supabaseServer()).from("snippets").insert({ workspace_id: ws.id, name: s(fd, "name")!, body: s(fd, "body")! });
  if (error) redirect("/snippets?error=" + encodeURIComponent("The snippet was not saved. A name and text are both required."));
  revalidatePath("/snippets");
}
export async function deleteSnippet(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("snippets").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/snippets");
}

// ───────── Task board ─────────
export async function assignTask(fd: FormData) {
  const { ws } = await requireStaff();
  const userId = String(fd.get("user_id") ?? "").trim();
  if (!await validTaskAssignee(ws.id, userId)) redirect("/tasks?error=" + encodeURIComponent("Choose a staff member of this workspace"));
  const { data, error } = await (await supabaseServer()).from("tasks").update({ assigned_to: userId || null }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).select("id").maybeSingle();
  if (error || !data) redirect("/tasks?error=" + encodeURIComponent("Could not assign task. Please try again"));
  revalidatePath("/tasks");
}
export async function toggleTaskBoard(fd: FormData) {
  const { ws } = await requireStaff();
  const { data, error } = await (await supabaseServer()).from("tasks")
    .update({ done: fd.get("done") === "true" })
    .eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).select("id").maybeSingle();
  if (error || !data) redirect("/tasks?error=" + encodeURIComponent("Could not update task. Please try again"));
  revalidatePath("/tasks");
}

// ───────── Invoices ─────────
export async function createInvoice(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const contactId = String(fd.get("contact_id"));
  const kind = fd.get("kind") === "estimate" ? "estimate" : "invoice";
  const { count } = await db.from("invoices").select("id", { count: "exact", head: true }).eq("workspace_id", ws.id);
  const number = `${kind === "estimate" ? "EST" : "INV"}-${String((count ?? 0) + 1).padStart(4, "0")}`;
  if (!(await contactInWorkspace(db, ws.id, contactId))) redirect("/invoices?error=" + encodeURIComponent("Contact not found"));
  const { data: c } = await db.from("contacts").select("email").eq("id", contactId).eq("workspace_id", ws.id).single();
  const row = { workspace_id: ws.id, contact_id: contactId, number, kind, description: s(fd, "description") ?? "Services", amount_gbp: Number(fd.get("amount")) || 0, due_date: s(fd, "due_date") };
  const { data: inv, error } = await db.from("invoices").insert(row).select("id").single();
  if (error || !inv) redirect("/invoices?error=" + encodeURIComponent(error?.message ?? "Could not create"));
  let note = "";
  if (kind === "invoice") {
    try {
      const link = await (await import("@/lib/stripe")).createPayLink({ id: inv.id, number, description: row.description, amount_gbp: row.amount_gbp, email: c?.email });
      if (link) await db.from("invoices").update({ pay_url: link.url, stripe_session_id: link.sessionId }).eq("id", inv.id).eq("workspace_id", ws.id);
      else note = "Created without a payment link: add STRIPE_SECRET_KEY in Vercel.";
    } catch (e) { note = "Stripe: " + String(e); }
  }
  await logActivity(ws.id, "user", `created ${kind} ${number}`, "invoice", inv.id);
  redirect("/invoices" + (note ? `?error=${encodeURIComponent(note)}` : ""));
}
export async function sendInvoice(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data: inv } = await db.from("invoices").select("*").eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).maybeSingle();
  if (!inv) redirect("/invoices?error=" + encodeURIComponent("Invoice not found"));
  const { data: c } = await db.from("contacts").select("*").eq("id", inv.contact_id).eq("workspace_id", ws.id).maybeSingle();
  if (!c) redirect("/invoices?error=" + encodeURIComponent("The contact for this invoice no longer exists"));
  const due = inv.due_date ? ` Due ${inv.due_date}.` : "";
  const body = inv.kind === "estimate"
    ? `Hi ${c.first_name || "there"},\n\nHere is your estimate ${inv.number}: ${inv.description}, £${Number(inv.amount_gbp).toFixed(2)}.\n\nReply to this email to accept it and we will get started.\n\nBest wishes,\n${ws.name}`
    : `Hi ${c.first_name || "there"},\n\nInvoice ${inv.number}: ${inv.description}, £${Number(inv.amount_gbp).toFixed(2)}.${due}\n\n${inv.pay_url ? `Pay securely online: ${inv.pay_url}` : "Reply to this email for payment details."}\n\nThank you,\n${ws.name}`;
  const r = await sendEmail(ws, c, `${inv.kind === "estimate" ? "Estimate" : "Invoice"} ${inv.number} from ${ws.name}`, body);
  if (!r.ok) redirect("/invoices?error=" + encodeURIComponent(notSent("email", r.error)));
  await db.from("invoices").update({ status: "sent" }).eq("id", inv.id).eq("workspace_id", ws.id);
  revalidatePath("/invoices");
}
export async function setInvoiceStatus(fd: FormData) {
  const { ws } = await requireStaff();
  const status = String(fd.get("status"));
  must(await (await supabaseServer()).from("invoices").update({ status, ...(status === "paid" ? { paid_at: new Date().toISOString() } : {}) }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/invoices");
}

// ───────── Retainers (monthly card subscriptions) ─────────
export async function createRetainer(fd: FormData) {
  const { ws } = await requireStaff();
  await requireAdmin();
  const db = await supabaseServer();
  const contactId = String(fd.get("contact_id"));
  if (!(await contactInWorkspace(db, ws.id, contactId))) redirect("/retainers?error=" + encodeURIComponent("Contact not found"));
  const { data: c } = await db.from("contacts").select("email").eq("id", contactId).eq("workspace_id", ws.id).single();
  const row = { workspace_id: ws.id, contact_id: contactId, description: s(fd, "description") ?? "Monthly retainer", amount_gbp: Number(fd.get("amount")) || 0 };
  const { data: r, error } = await db.from("retainers").insert(row).select("id").single();
  if (error || !r) redirect("/retainers?error=" + encodeURIComponent(error?.message ?? "Could not create"));
  let note = "";
  try {
    const link = await (await import("@/lib/stripe")).createRetainerLink({ id: r.id, description: row.description, amount_gbp: row.amount_gbp, email: c?.email });
    if (link) await db.from("retainers").update({ checkout_url: link.url }).eq("id", r.id).eq("workspace_id", ws.id);
    else note = "Created without a card link: add STRIPE_SECRET_KEY in Vercel.";
  } catch (e) { note = "Stripe: " + String(e); }
  await logActivity(ws.id, "user", "created retainer", "retainer", r.id, `£${row.amount_gbp}/month`);
  redirect("/retainers" + (note ? `?error=${encodeURIComponent(note)}` : ""));
}
export async function sendRetainerLink(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data: r } = await db.from("retainers").select("*").eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).maybeSingle();
  if (!r) redirect("/retainers?error=" + encodeURIComponent("Retainer not found"));
  if (!r.checkout_url) redirect("/retainers?error=" + encodeURIComponent("This retainer has no card link yet. Add STRIPE_SECRET_KEY in Vercel, then create it again."));
  const { data: c } = await db.from("contacts").select("*").eq("id", r.contact_id).eq("workspace_id", ws.id).maybeSingle();
  if (!c) redirect("/retainers?error=" + encodeURIComponent("The contact for this retainer no longer exists"));
  const body = `Hi ${c.first_name || "there"},\n\nTo start your monthly plan (${r.description}, £${Number(r.amount_gbp).toFixed(2)} per month), please add your card using the secure button below. You will be charged each month automatically and can cancel any time by letting us know.\n\n[button: Set up monthly payment | ${r.checkout_url}]\n\nThank you,\n${ws.name}`;
  const sent = await sendEmail(ws, c, `Your monthly plan with ${ws.name}`, body);
  if (!sent.ok) redirect("/retainers?error=" + encodeURIComponent(notSent("email", sent.error)));
  revalidatePath("/retainers");
}
export async function cancelRetainer(fd: FormData) {
  const { ws } = await requireStaff();
  await requireAdmin();
  const db = await supabaseServer();
  const { data: r } = await db.from("retainers").select("*").eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).single();
  if (!r) return;
  if (r.stripe_subscription_id) await (await import("@/lib/stripe")).cancelStripeSubscription(r.stripe_subscription_id);
  must(await db.from("retainers").update({ status: "cancelled" }).eq("id", r.id).eq("workspace_id", ws.id));
  await logActivity(ws.id, "user", "cancelled retainer", "retainer", r.id);
  revalidatePath("/retainers");
}

// ───────── Integrations ─────────
export async function syncFacebookNow() {
  const { ws } = await requireStaff();
  const r = await (await import("@/lib/social")).syncSocialInbox(ws.id);
  await logActivity(ws.id, "user", "synced Facebook and Instagram inbox", "integration", undefined, `${r.imported} imported${r.error ? `, ${r.error}` : ""}`);
  redirect(`/integrations?synced=${r.imported}${r.error ? `&error=${encodeURIComponent(r.error)}` : ""}`);
}

// ───────── Proposals ─────────
export async function createProposal(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  if (!(await contactInWorkspace(db, ws.id, String(fd.get("contact_id"))))) redirect("/proposals?error=" + encodeURIComponent("Contact not found"));
  const { error } = await db.from("proposals").insert({ workspace_id: ws.id, contact_id: String(fd.get("contact_id")), title: s(fd, "title") ?? "Proposal", body: s(fd, "body") ?? "", amount_gbp: fd.get("amount") ? Number(fd.get("amount")) : null });
  redirect("/proposals" + (error ? `?error=${encodeURIComponent(error.message)}` : ""));
}
export async function sendProposal(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const { data: p } = await db.from("proposals").select("*").eq("id", String(fd.get("id"))).eq("workspace_id", ws.id).single();
  if (!p) redirect("/proposals?error=" + encodeURIComponent("Proposal not found"));
  const { data: c } = await db.from("contacts").select("*").eq("id", p.contact_id).eq("workspace_id", ws.id).maybeSingle();
  if (!c) redirect("/proposals?error=" + encodeURIComponent("The contact for this proposal no longer exists"));
  const url = `${process.env.NEXT_PUBLIC_APP_URL}/f/proposal/${p.token}`;
  const body = `Hi ${c.first_name || "there"},\n\nThank you for your time. I have put your proposal together: ${p.title}${p.amount_gbp != null ? ` (£${Number(p.amount_gbp).toLocaleString("en-GB")})` : ""}.\n\n[button: View and accept your proposal | ${url}]\n\nIf you have any questions, just reply to this email.\n\nBest wishes,\n${ws.name}`;
  const r = await sendEmail(ws, c, `Your proposal from ${ws.name}: ${p.title}`, body);
  if (!r.ok) redirect("/proposals?error=" + encodeURIComponent(notSent("email", r.error)));
  if (p.status === "draft") await db.from("proposals").update({ status: "sent" }).eq("id", p.id).eq("workspace_id", ws.id);
  await logActivity(ws.id, "user", "sent proposal", "proposal", p.id, p.title);
  revalidatePath("/proposals");
}
export async function deleteProposal(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("proposals").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/proposals");
}

// ───────── Content calendar ─────────
export async function savePost(fd: FormData) {
  const { ws } = await requireStaff();
  const at = s(fd, "scheduled_at");
  if (!at || !s(fd,"caption")) redirect("/calendar?error=Pick a date and enter a caption");
  const when = new Date(new Date(at + "Z").getTime() - londonOffsetMs(at));
  if (!Number.isFinite(when.getTime())) redirect("/calendar?error=Invalid date and time");
  const db = await supabaseServer();
  const assets = Array.from(new Set(fd.getAll("asset_ids").map(String).filter(Boolean)));
  if (assets.length > 10 || assets.some(id => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) redirect("/calendar?error=Invalid media selection");
  const { error } = await db.rpc("create_post_with_media", {
    p_workspace: ws.id, p_client: s(fd,"client") ?? "Kydos Digital", p_platform: s(fd,"platform") ?? "facebook", p_caption: s(fd,"caption"), p_media_url: s(fd,"media_url"),
    p_scheduled_at: when.toISOString(), p_approval: fd.get("for_approval") === "on", p_assets: assets,
  });
  if (error) redirect("/calendar?error=" + encodeURIComponent("The post could not be saved. Check caption, date and media selection."));
  revalidatePath("/calendar");
}
export async function setPostStatus(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("content_posts").update({ status: String(fd.get("status")) }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/calendar");
}
export async function deletePost(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("content_posts").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/calendar");
}
export async function createShare(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("calendar_shares").insert({ workspace_id: ws.id, client: s(fd, "client") ?? "Kydos Digital" }));
  revalidatePath("/calendar");
}
export async function deleteShare(fd: FormData) {
  const { ws } = await requireStaff();
  must(await (await supabaseServer()).from("calendar_shares").delete().eq("token", String(fd.get("token"))).eq("workspace_id", ws.id));
  revalidatePath("/calendar");
}


// ───────── Bulk contact actions ─────────
const ids = (fd: FormData) => fd.getAll("ids").map(String).filter(Boolean).slice(0, 500);

export async function bulkTag(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  const tag = s(fd, "tag");
  const list = ids(fd);
  if (!tag || !list.length) redirect("/contacts?error=" + encodeURIComponent("Select contacts and type a tag first"));
  const { data: rows } = await db.from("contacts").select("id,tags").eq("workspace_id", ws.id).in("id", list);
  let n = 0;
  for (const c of rows ?? []) {
    if ((c.tags ?? []).includes(tag!)) continue;
    must(await db.from("contacts").update({ tags: [...(c.tags ?? []), tag] }).eq("id", c.id).eq("workspace_id", ws.id));
    await fireTrigger(ws.id, c.id, { type: "tag_added", tag: tag! });
    n++;
  }
  await logActivity(ws.id, "user", `bulk tagged ${n} contacts "${tag}"`, "contact", list[0]);
  redirect(`/contacts?done=${encodeURIComponent(`Tagged ${n} contact${n === 1 ? "" : "s"} "${tag}"`)}`);
}

export async function bulkEnrol(fd: FormData) {
  const {enrolAutomationOnce}=await import("@/lib/automationEnrolment");
  const { ws } = await requireStaff();
  const list = ids(fd);
  const autoId = String(fd.get("automation_id") ?? "");
  if (!autoId || !list.length) redirect("/contacts?error=" + encodeURIComponent("Select contacts and an automation first"));
  const admin = supabaseAdmin();
  const { data: a } = must(await admin.from("automations").select("id").eq("id", autoId).eq("workspace_id", ws.id).eq("active", true).maybeSingle());
  if (!a) redirect("/contacts?error=" + encodeURIComponent("Automation not found"));
  // Only enrol contacts that belong to this workspace (the admin client bypasses RLS).
  const { data: owned } = must(await admin.from("contacts").select("id").eq("workspace_id", ws.id).in("id", list));
  const ownedIds = (owned ?? []).map((c) => c.id);
  let n = 0;
  for (const cid of ownedIds) {
    if ((await enrolAutomationOnce(ws.id,autoId,cid)).created) n++;
  }
  redirect(`/contacts?done=${encodeURIComponent(`Enrolled ${n} contact${n === 1 ? "" : "s"}`)}`);
}

export async function bulkDelete(fd: FormData) {
  const { ws } = await requireAdmin();
  const db = await supabaseServer();
  const list = ids(fd);
  if (!list.length) redirect("/contacts?error=" + encodeURIComponent("Select contacts first"));
  must(await db.from("contacts").delete().eq("workspace_id", ws.id).in("id", list));
  await logActivity(ws.id, "user", `bulk deleted ${list.length} contacts`, "contact");
  redirect(`/contacts?done=${encodeURIComponent(`Deleted ${list.length} contact${list.length === 1 ? "" : "s"}`)}`);
}

export async function setLostReason(fd: FormData) {
  const { ws } = await requireStaff();
  const db = await supabaseServer();
  must(await db.from("opportunities").update({ lost_reason: s(fd, "lost_reason") ?? null }).eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/pipeline");
}

// ───────── WhatsApp templates ─────────
export async function submitWaTemplate(fd: FormData) {
  const {ws}=await requireAdmin();
  if(ws.slug!==(process.env.MCP_WORKSPACE_SLUG??"kydos-digital")) redirect("/whatsapp?error=WhatsApp%20is%20not%20assigned%20to%20this%20workspace");
  const { createWaTemplate } = await import("@/lib/whatsappTemplates");
  const name = String(fd.get("name") ?? "").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  const body = String(fd.get("body") ?? "").trim();
  if (!name || !body) redirect("/whatsapp?error=" + encodeURIComponent("A name and message are required."));
  const vars = new Set(body.match(/\{\{\d+\}\}/g) ?? []).size;
  const examples = String(fd.get("examples") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (vars > examples.length) redirect("/whatsapp?error=" + encodeURIComponent(`Give ${vars} example value${vars === 1 ? "" : "s"}, comma separated. Meta needs them to review the template.`));
  const quickReplies=String(fd.get("quick_replies")??"").split("\n").map(x=>x.trim()).filter(Boolean);
  if(quickReplies.length>3||quickReplies.some(x=>x.length>25)||new Set(quickReplies.map(x=>x.toLowerCase())).size!==quickReplies.length) redirect("/whatsapp?error=Use%20up%20to%20three%20unique%20quick%20replies%20up%20to%2025%20characters");
  const r = await createWaTemplate({ name, category: fd.get("category") === "MARKETING" ? "MARKETING" : "UTILITY", language: String(fd.get("language") || "en_GB"), body, footer: s(fd, "footer") ?? undefined, examples,quickReplies });
  if (!r.ok) redirect("/whatsapp?error=" + encodeURIComponent(r.error));
  revalidatePath("/whatsapp");
  redirect("/whatsapp?msg=" + encodeURIComponent("Submitted to Meta. Approval usually takes minutes to a day."));
}

export async function removeWaTemplate(fd: FormData) {
  const {ws}=await requireAdmin();
  if(ws.slug!==(process.env.MCP_WORKSPACE_SLUG??"kydos-digital")) redirect("/whatsapp?error=WhatsApp%20is%20not%20assigned%20to%20this%20workspace");
  const { deleteWaTemplate } = await import("@/lib/whatsappTemplates");
  const r = await deleteWaTemplate(String(fd.get("name")));
  if (!r.ok) redirect("/whatsapp?error=" + encodeURIComponent(r.error));
  revalidatePath("/whatsapp");
  redirect("/whatsapp?msg=" + encodeURIComponent("Template deleted."));
}

// ───────── Call tracking numbers ─────────
export async function addTrackingNumber(fd: FormData) {
  const { ws } = await requireAdmin();
  const { toE164 } = await import("@/lib/messaging");
  const number = toE164(String(fd.get("number") ?? ""));
  if (!number) redirect("/call-tracking?error=" + encodeURIComponent("Enter the number in full, e.g. +447..."));
  const { error } = await (await supabaseServer()).from("tracking_numbers").insert({ workspace_id: ws.id, number, label: s(fd, "label")!, utm_source: s(fd, "utm_source"), utm_medium: s(fd, "utm_medium"), utm_campaign: s(fd, "utm_campaign") });
  if (error) redirect("/call-tracking?error=" + encodeURIComponent(error.message.includes("duplicate") ? "That number is already added." : error.message));
  revalidatePath("/call-tracking");
}
export async function removeTrackingNumber(fd: FormData) {
  const { ws } = await requireAdmin();
  must(await (await supabaseServer()).from("tracking_numbers").delete().eq("id", String(fd.get("id"))).eq("workspace_id", ws.id));
  revalidatePath("/call-tracking");
}

// Confirmed marketing actions are workspace-owned definitions, not open/click tracking.
export async function createMarketingAction(fd:FormData){
 const {ws}=await requireAdmin();
 const slug=String(fd.get("slug")??"").trim(),label=String(fd.get("label")??"").trim(),tag=String(fd.get("tag")??"").trim(),requiredTag=String(fd.get("required_tag")??"").trim();
 const expires=String(fd.get("expires_at")??"").trim();
 const {actionSlug}=await import("@/lib/marketingActionLinks");
 const fail=(message:string)=>redirect("/templates?error="+encodeURIComponent(message));
 if(!actionSlug.test(slug)||!label||label.length>100||/[\[\]|\r\n]/.test(label)||!tag||tag.length>100||requiredTag.length>100)fail("Invalid action link name, button label or tag.");
 const expiry=expires?new Date(expires+"T23:59:59.999Z"):null;
 if(expiry&&(!Number.isFinite(expiry.getTime())||expiry.getTime()<=Date.now()))fail("Choose a future expiry date.");
 const {error}=await supabaseAdmin().from("marketing_action_links").insert({workspace_id:ws.id,slug,label,tag,required_tag:requiredTag||null,stop_marketing:fd.get("stop_marketing")==="on",expires_at:expiry?.toISOString()??null});
 if(error)fail("Action could not be created. Use a unique name.");
 revalidatePath("/templates");redirect("/templates");
}
export async function disableMarketingAction(fd:FormData){
 const {ws}=await requireAdmin();
 const {error}=await supabaseAdmin().from("marketing_action_links").update({active:false}).eq("workspace_id",ws.id).eq("id",String(fd.get("id")??""));
 if(error)redirect("/templates?error=Action%20could%20not%20be%20disabled");
 revalidatePath("/templates");redirect("/templates");
}

export async function reviewWorkspaceNotification(fd:FormData){
 const {ws}=await requireAdmin();
 const {error}=await supabaseAdmin().from("workspace_notifications").update({reviewed_at:new Date().toISOString()}).eq("workspace_id",ws.id).eq("id",String(fd.get("id")??"")).is("reviewed_at",null);
 if(error)redirect("/notifications?error=Unable%20to%20review%20notification");
 revalidatePath("/notifications");
}


export async function updateMarketingContactProtection(fd:FormData){
 const {ws}=await requireAdmin();
 const id=String(fd.get("contact_id")??""),reason=String(fd.get("reason")??"").trim();
 const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 if(userError||!user.user||!reason||reason.length>250)redirect(`/contacts/${id}?error=Supply%20a%20reason%20for%20marketing%20protection`);
 const {data,error}=await supabaseAdmin().rpc("set_marketing_contact_protection",{p_workspace:ws.id,p_contact:id,p_actor:user.user.id,p_suppress:fd.get("marketing_suppressed")==="on",p_test:fd.get("marketing_test_contact")==="on",p_reason:reason});
 if(error||data!==true)redirect(`/contacts/${id}?error=Marketing%20protection%20could%20not%20be%20saved`);
 revalidatePath(`/contacts/${id}`);redirect(`/contacts/${id}?msg=Marketing%20protection%20saved`);
}


export async function saveMarketingRateLimit(fd:FormData){
 const {ws}=await requireAdmin();const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 const channel=String(fd.get("channel")??""),h=String(fd.get("hourly")??""),d=String(fd.get("daily")??"");
 if(userError||!user.user||!/^\d{1,5}$/.test(h)||!/^\d{1,5}$/.test(d))redirect("/marketing-protection?error=Enter%20valid%20whole-number%20sending%20limits");
 const {data,error}=await supabaseAdmin().rpc("set_marketing_rate_limit",{p_workspace:ws.id,p_channel:channel,p_hour:Number(h),p_day:Number(d),p_actor:user.user.id});
 if(error||data!==true)redirect("/marketing-protection?error=Limits%20could%20not%20be%20saved");
 redirect("/marketing-protection");
}

export async function saveBookingEmailMode(fd:FormData){
 const {ws}=await requireAdmin();
 const mode=String(fd.get("mode")??"");
 const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 if(userError||!user.user||!["off","test","live"].includes(mode))redirect("/marketing-protection?error=Invalid%20booking%20email%20settings");
 const {bookingEmailConfig}=await import("@/lib/bookingEmails");
 const gate=bookingEmailConfig();
 if(mode!=="off"&&(!gate||gate.slug!==ws.slug||gate.mode!==mode))redirect("/marketing-protection?error=Booking%20email%20mode%20is%20not%20enabled%20in%20deployment");
 const {data,error}=await supabaseAdmin().rpc("set_booking_email_mode",{p_workspace:ws.id,p_mode:mode,p_actor:user.user.id});
 if(error||data!==true)redirect("/marketing-protection?error=Booking%20email%20settings%20could%20not%20be%20saved");
 redirect("/marketing-protection");
}

export async function setCampaignPaused(fd:FormData){
 const {ws}=await requireAdmin();
 const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 const channel=String(fd.get("channel")??""),id=String(fd.get("id")??""),action=String(fd.get("action")??"");
 if(userError||!user.user||!["email","whatsapp"].includes(channel)||!["pause","resume"].includes(action)||!/^([a-f0-9]{8}-){1}[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))redirect("/broadcast?error=Invalid%20campaign%20control");
 const {data,error}=await supabaseAdmin().rpc("set_durable_campaign_pause",{p_workspace:ws.id,p_batch:id,p_channel:channel,p_paused:action==="pause",p_actor:user.user.id});
 if(error||data!==true)redirect("/broadcast?error=Campaign%20is%20not%20available%20for%20this%20action");
 redirect("/broadcast");
}

export async function createCampaignSeries(fd:FormData){
 const {ws}=await requireAdmin();const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();
 const first=String(fd.get("first")??""),count=Number(fd.get("count")),cadence=String(fd.get("cadence")??"");
 if(userError||!user.user||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(first)||!Number.isInteger(count)||count<2||count>12||!["weekly","fortnightly","monthly"].includes(cadence))redirect("/broadcast?error=Choose%20a%20valid%20recurrence");
 const {data,error}=await supabaseAdmin().rpc("create_marketing_campaign_series",{p_workspace:ws.id,p_key:String(fd.get("key")??""),p_source:String(fd.get("source")??""),p_actor:user.user.id,p_cadence:cadence,p_first:first,p_count:count});
 if(error||!data)redirect("/broadcast?error=Series%20could%20not%20be%20created%20check%20dates%20and%20audience");
 redirect("/broadcast?draft_saved=1");
}
export async function controlCampaignSeries(fd:FormData){
 const {ws}=await requireAdmin();const {data:user,error:userError}=await (await supabaseServer()).auth.getUser();const id=String(fd.get("id")??""),action=String(fd.get("action")??"");
 if(userError||!user.user||!["approve","release","cancel","cancel_remaining"].includes(action))redirect("/broadcast?error=Invalid%20series%20action");
 const db=supabaseAdmin();
 if(action==="release"){
  if(fd.get("release_confirm")!=="on")redirect("/broadcast?error=Explicit%20series%20release%20confirmation%20required");
  const {data:d,error}=await db.from("marketing_campaign_series").select("channel,status").eq("workspace_id",ws.id).eq("id",id).maybeSingle();
  if(error||!d||!["approved","released"].includes(d.status))redirect("/broadcast?error=Approve%20the%20series%20first");
  const enabled=d.channel==="email"?(await import("@/lib/emailCampaignPilot")).emailPilotEnabled(ws.id):(await import("@/lib/whatsappCampaignQueue")).whatsappQueueEnabled(ws.id);
  if(!enabled)redirect("/broadcast?error=Durable%20queue%20must%20be%20enabled%20for%20this%20workspace");
 }
 const result=action==="cancel_remaining"?await db.rpc("cancel_campaign_series_remaining",{p_workspace:ws.id,p_series:id,p_actor:user.user.id}):await db.rpc("transition_campaign_series",{p_workspace:ws.id,p_series:id,p_actor:user.user.id,p_action:action});
 if(result.error||(action==="cancel_remaining"?typeof result.data!=="number":result.data!==true))redirect("/broadcast?error=Series%20action%20failed%20or%20schedule%20changed");
 redirect("/broadcast");
}
