// The contact, product and VAT choices offered by the line item form.
import type { SupabaseClient } from "@supabase/supabase-js";
import { billingSettings } from "./accounting";

export async function formChoices(db: SupabaseClient, wsId: string) {
  const [{ data: contacts }, { data: products }, settings] = await Promise.all([
    db.from("contacts").select("id,first_name,last_name,email,company").eq("workspace_id", wsId).order("first_name").limit(2000),
    db.from("products").select("id,name,description,unit_price,vat_rate").eq("workspace_id", wsId).eq("active", true).order("name"),
    billingSettings(db, wsId),
  ]);
  return {
    settings,
    contacts: (contacts ?? []).map((c) => ({ id: c.id as string, label: `${[c.first_name, c.last_name].filter(Boolean).join(" ") || c.email || "Unnamed"}${c.company ? ` (${c.company})` : ""}` })),
    products: (products ?? []).map((p) => ({ ...p, unit_price: Number(p.unit_price), vat_rate: Number(p.vat_rate) })),
    vat: { registered: settings.vat_registered, rate: Number(settings.default_vat_rate), dueDays: settings.due_days },
  };
}
