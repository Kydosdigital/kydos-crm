import { supabaseAdmin } from "./supabase/admin";
import { analyse, loadEngagement } from "./engagement";

export type ListFilter = {
  tags_any?: string[]; tags_all?: string[]; tags_none?: string[];
  source?: string; state?: string; has_email?: boolean; has_phone?: boolean;
  created_within_days?: number; field?: string; q?: string;
};

type C = { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null; company: string | null; tags: string[]; custom: Record<string, unknown>; source: string | null; created_at: string; email_opt_out: boolean; sms_opt_out: boolean; whatsapp_opt_out?:boolean|null; workspace_id: string };

/** Contacts matching a smart list filter. Capped at 5000 rows. */
export async function matchList(wsId: string, f: ListFilter, options?: {requireComplete?: boolean}): Promise<C[]> {
  const db = supabaseAdmin();
  if (options?.requireComplete && f.state) throw new Error("Engagement-state audiences require the durable campaign integration.");
  let q = db.from("contacts").select("*", options?.requireComplete ? {count:"exact"} : undefined).eq("workspace_id", wsId).limit(5000);
  if (f.tags_all?.length) q = q.contains("tags", f.tags_all);
  if (f.tags_any?.length) q = q.overlaps("tags", f.tags_any);
  if (f.source) q = q.eq("source", f.source);
  if (f.has_email) q = q.not("email", "is", null);
  if (f.has_phone) q = q.not("phone", "is", null);
  if (f.created_within_days) q = q.gte("created_at", new Date(Date.now() - f.created_within_days * 864e5).toISOString());
  if (f.q) q = q.or(`first_name.ilike.%${f.q}%,last_name.ilike.%${f.q}%,email.ilike.%${f.q}%,company.ilike.%${f.q}%`);
  const result = await q;
  if (options?.requireComplete && (result.error || result.count === null || result.count !== (result.data ?? []).length)) throw new Error("Smart list could not be completely evaluated. Use a tag or a smaller list.");
  let rows = (result.data ?? []) as C[];
  if (f.tags_none?.length) rows = rows.filter((c) => !f.tags_none!.some((t) => c.tags.includes(t)));
  if (f.field) {
    const [k, v] = f.field.split("=");
    rows = rows.filter((c) => String(c.custom?.[k.trim()] ?? "").toLowerCase() === (v ?? "").trim().toLowerCase());
  }
  if (f.state) {
    const { msgs, events, contacts } = await loadEngagement(wsId, 90);
    const st = new Map(analyse(msgs, events, contacts).rows.map((r) => [r.contact.id, r.state]));
    rows = rows.filter((c) => st.get(c.id) === f.state);
  }
  return rows;
}
