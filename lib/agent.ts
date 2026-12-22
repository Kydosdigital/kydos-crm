import { supabaseAdmin } from "./supabase/admin";
import { analyse, loadEngagement, PLAYBOOK, STATE_LABEL, type State } from "./engagement";
import { sendEmail, sendSms } from "./messaging";
import { sendFromOutlook } from "./outlook";
import { sendWhatsAppText } from "./whatsapp";

// The communications agent. Everything here is built, but nothing calls the model unless
// ANTHROPIC_API_KEY is set AND the workspace agent_mode is not "off". Drafts always land in the approval queue
// unless agent_mode is "auto", and replies from contacts always wait for a human.

export const agentAvailable = () => !!process.env.ANTHROPIC_API_KEY;

type Ws = { id: string; name: string; email_from: string | null; sms_from: string | null; whatsapp_from: string | null; business_address: string | null; agent_mode: string };

const inQuietHours = () => {
  const h = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Europe/London" }).format(new Date()));
  return h < 8 || h >= 20;
};

export async function draftFor(ws: Ws, contactId: string, state: State) {
  if (!agentAvailable()) return { ok: false as const, error: "No ANTHROPIC_API_KEY set, agent is paused" };
  const db = supabaseAdmin();
  const [{ data: contact }, { data: kb }, { data: msgs }, { data: events }] = await Promise.all([
    db.from("contacts").select("*").eq("id", contactId).eq("workspace_id", ws.id).single(),
    db.from("knowledge_items").select("kind,title,body").eq("workspace_id", ws.id).eq("active", true),
    db.from("messages").select("channel,direction,subject,body,status,created_at").eq("contact_id", contactId).eq("workspace_id", ws.id).eq("google_workspace_import", false).order("created_at", { ascending: false }).limit(12),
    db.from("message_events").select("type,url,machine,created_at").eq("contact_id", contactId).order("created_at", { ascending: false }).limit(20),
  ]);
  if (!contact) return { ok: false as const, error: "Contact not found" };
  const channel = contact.phone && (msgs ?? []).some((m) => m.channel === "whatsapp" && m.direction === "in") ? "whatsapp" : contact.email ? "email" : "whatsapp";

  const system = `You are the sales communications agent for ${ws.name}, a UK digital marketing agency. You write emails and WhatsApp messages that move a lead towards booking a call.
Rules: British spelling, no em dashes, warm and direct, short (email under 120 words, WhatsApp under 60). One clear call to action per message. Ask one discovery question when it helps (goal, budget, timeline, current provider). Look for upsell and cross-sell chances from the offer ladder. Never invent prices, results or services that are not in the knowledge base. Never pressure or mislead. If the contact asks for pricing disputes, complaints or legal matters, set escalate to true.
Return ONLY JSON: {"hypothesis": string, "tactic": string, "subject": string|null, "body": string, "escalate": boolean}`;
  const user = `KNOWLEDGE BASE\n${(kb ?? []).map((k) => `[${k.kind}] ${k.title}: ${k.body}`).join("\n") || "(empty)"}

CONTACT: ${[contact.first_name, contact.last_name, contact.company, contact.email].filter(Boolean).join(", ")}; tags: ${(contact.tags ?? []).join(", ")}
ENGAGEMENT STATE: ${STATE_LABEL[state]}. Playbook hint: ${PLAYBOOK[state].why} ${PLAYBOOK[state].do}
RECENT EVENTS (newest first): ${JSON.stringify(events ?? [])}
CONVERSATION (newest first): ${JSON.stringify(msgs ?? [])}
Preferred channel: ${channel}. Write the next message.`;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": process.env.ANTHROPIC_API_KEY!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: process.env.AGENT_MODEL ?? "claude-sonnet-5-5", max_tokens: 1200, system, messages: [{ role: "user", content: user }] }),
  });
  const j = await r.json();
  if (!r.ok) return { ok: false as const, error: j?.error?.message ?? `Anthropic ${r.status}` };
  const raw: string = j.content?.[0]?.text ?? "";
  let out: { hypothesis: string; tactic: string; subject: string | null; body: string; escalate: boolean };
  try { out = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)); } catch { return { ok: false as const, error: "Model returned invalid JSON" }; }
  const { data: d } = await db.from("agent_drafts").insert({
    workspace_id: ws.id, contact_id: contactId, channel, subject: out.subject, body: out.body, state,
    hypothesis: out.hypothesis, tactic: out.tactic, source: "ai", status: "pending",
  }).select("id").single();
  return { ok: true as const, id: d?.id as string, escalate: out.escalate };
}

export async function sendDraft(wsRow: Ws, draftId: string, options?: {auto?: boolean; edits?: {subject:string|null;body:string}}) {
  const db = supabaseAdmin();
  const {data,error}=await db.rpc("claim_agent_draft",{p_workspace:wsRow.id,p_draft:draftId,p_auto:options?.auto===true,p_edit:Boolean(options?.edits),p_subject:options?.edits?.subject??null,p_body:options?.edits?.body??null});
  const d=(data??[])[0];
  if (error || !d || d.workspace_id!==wsRow.id || !d.dispatch_token) return {ok:false as const,error:"Draft not pending or claim unavailable; review before retrying."};
  let outcome:"sent"|"failed"|"unknown"="failed";
  let attempted=false;
  try {
    const {data:c,error:contactError}=await db.from("contacts").select("*").eq("id",d.contact_id).eq("workspace_id",wsRow.id).single();
    if (contactError || !c) throw new Error("Contact unavailable");
    if (d.channel==="email" ? !c.email || c.email_opt_out!==false : !c.phone || (d.channel==="whatsapp"?(c.whatsapp_opt_out??c.sms_opt_out):c.sms_opt_out)!==false) throw new Error("Recipient blocked");
    const {data:policy,error:policyError}=await db.rpc("marketing_dispatch_allowed",{p_workspace:wsRow.id,p_contact:c.id,p_channel:d.channel,p_destination:d.channel==="email"?c.email:c.phone,p_test_only:false});
    if(policyError||policy!==true)throw new Error("Marketing protection blocked the draft");
    let res:{ok:boolean;error?:string};
    if (d.channel==="email") {
      const {data:conn,error:connectionError}=await db.from("mail_connections").select("workspace_id").eq("workspace_id",wsRow.id).maybeSingle();
      if (connectionError) throw new Error("Mailbox lookup failed");
      attempted=true;
      const subject=d.subject??`A note from ${wsRow.name}`;
      res=conn?await sendFromOutlook(wsRow,c,subject,d.body,"live"):await sendEmail(wsRow,c,subject,d.body,{requireReceipt:true,marketingMode:"live"});
    } else if (d.channel==="whatsapp") {attempted=true;res=await sendWhatsAppText(wsRow,c,d.body,"live");}
    else if (d.channel==="sms") {attempted=true;res=await sendSms(wsRow,c,d.body,"sms","live");}
    else throw new Error("Unsupported channel");
    outcome=res.ok?"sent":["blocked","rate_limited","rate_limited_daily","Error: rate_limited","Error: rate_limited_daily"].includes(res.error??"")?"failed":"unknown";
  } catch { outcome=attempted?"unknown":"failed"; }
  const final=await db.rpc("finish_agent_draft",{p_workspace:wsRow.id,p_draft:draftId,p_token:d.dispatch_token,p_result:outcome});
  if (final.error || final.data!==true) return {ok:false as const,error:"Delivery outcome not recorded; verify before creating a replacement."};
  return outcome==="sent"?{ok:true as const}:{ok:false as const,error:outcome==="unknown"?"Provider outcome uncertain; verify before creating a replacement.":"Dispatch blocked before provider call."};
}

/** Scheduled sweep: finds contacts who need a nudge and drafts for them. Does nothing unless the agent is on and a key exists. */
export async function agentSweep() {
  const db = supabaseAdmin();
  const {error:quarantineError}=await db.rpc("quarantine_agent_drafts");
  if (quarantineError) throw new Error("Agent draft quarantine unavailable.");
  if (!agentAvailable() || inQuietHours()) return { drafted: 0, sent: 0 };
  const { data: list } = await db.from("workspaces").select("*").neq("agent_mode", "off");
  let drafted = 0, sent = 0;
  for (const ws of (list ?? []) as Ws[]) {
    const { msgs, events, contacts } = await loadEngagement(ws.id, 60);
    const { rows } = analyse(msgs, events, contacts);
    const { data: recent } = await db.from("agent_drafts").select("contact_id,status,created_at").eq("workspace_id", ws.id).gte("created_at", new Date(Date.now() - 3 * 864e5).toISOString());
    const blocked = new Set((recent ?? []).map((x) => x.contact_id));
    const due = rows
      .filter((r) => ["reply_waiting", "opened", "clicked", "unseen", "cold"].includes(r.state) && !blocked.has(r.contact.id) && !r.contact.email_opt_out)
      .filter((r) => r.state === "reply_waiting" || (r.lastTouch && Date.now() - Date.parse(r.lastTouch) > 2 * 864e5))
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
    for (const r of due) {
      const res = await draftFor(ws, r.contact.id, r.state);
      if (!res.ok) break;
      drafted++;
      if (ws.agent_mode === "auto" && process.env.AGENT_AUTO_SEND_WORKSPACE_ID===ws.id && process.env.AGENT_AUTO_SEND_MODE==="enabled" && r.state !== "reply_waiting" && !res.escalate && res.id) {
        const s = await sendDraft(ws, res.id,{auto:true});
        if (s.ok) sent++;
      }
    }
  }
  return { drafted, sent };
}
