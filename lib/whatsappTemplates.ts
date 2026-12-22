// Manage WhatsApp message templates on the WhatsApp Business Account through the Meta Graph API.
import { ownsMetaConnection } from "./meta-connection";

const GRAPH = "https://graph.facebook.com/v23.0";

export type WaTemplate = { id: string; name: string; status: string; category: string; language: string; body: string; footer: string | null; reason: string | null };

function waConfigured(workspaceId: string) {
  return ownsMetaConnection(workspaceId) && !!process.env.WHATSAPP_TOKEN && !!process.env.WHATSAPP_WABA_ID;
}

export async function listWaTemplates(workspaceId: string): Promise<{ ok: true; items: WaTemplate[] } | { ok: false; error: string }> {
  if (!waConfigured(workspaceId)) return { ok: false, error: "WhatsApp Business is not connected to this workspace." };
  const r = await fetch(`${GRAPH}/${process.env.WHATSAPP_WABA_ID}/message_templates?limit=100&fields=id,name,status,category,language,components,rejected_reason`, { cache: "no-store", headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } });
  const j = await r.json();
  if (!r.ok) return { ok: false, error: j?.error?.message ?? `Meta ${r.status}` };
  const items = (j.data ?? []).map((t: { id: string; name: string; status: string; category: string; language: string; rejected_reason?: string; components?: { type: string; text?: string }[] }) => ({
    id: t.id, name: t.name, status: t.status, category: t.category, language: t.language,
    body: t.components?.find((c) => c.type === "BODY")?.text ?? "",
    footer: t.components?.find((c) => c.type === "FOOTER")?.text ?? null,
    reason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : null,
  }));
  return { ok: true, items };
}

export async function createWaTemplate(workspaceId: string, input: { name: string; category: "UTILITY" | "MARKETING"; language: string; body: string; footer?: string; examples: string[] }) {
  if (!waConfigured(workspaceId)) return { ok: false as const, error: "WhatsApp Business is not connected to this workspace." };
  const vars = new Set(input.body.match(/\{\{\d+\}\}/g) ?? []).size;
  const components: Record<string, unknown>[] = [{ type: "BODY", text: input.body, ...(vars ? { example: { body_text: [input.examples.slice(0, vars)] } } : {}) }];
  if (input.footer) components.push({ type: "FOOTER", text: input.footer });
  const r = await fetch(`${GRAPH}/${process.env.WHATSAPP_WABA_ID}/message_templates`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ name: input.name, category: input.category, language: input.language, components }),
  });
  const j = await r.json();
  if (!r.ok) return { ok: false as const, error: j?.error?.error_user_msg ?? j?.error?.message ?? `Meta ${r.status}` };
  return { ok: true as const };
}

export async function deleteWaTemplate(workspaceId: string, name: string) {
  if (!waConfigured(workspaceId)) return { ok: false as const, error: "WhatsApp Business is not connected to this workspace." };
  const r = await fetch(`${GRAPH}/${process.env.WHATSAPP_WABA_ID}/message_templates?name=${encodeURIComponent(name)}`, { method: "DELETE", headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` } });
  const j = await r.json();
  if (!r.ok) return { ok: false as const, error: j?.error?.message ?? `Meta ${r.status}` };
  return { ok: true as const };
}
