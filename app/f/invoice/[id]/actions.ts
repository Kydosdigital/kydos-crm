"use server";

import { revalidatePath } from "next/cache";
import { verifyPayToken } from "@/lib/billing";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { notifyOwner } from "@/lib/notify";
import { logActivity } from "@/lib/log";

// Public: the signed token from the client's link is the only credential.
export async function respondToEstimate(fd: FormData) {
  const id = String(fd.get("id") ?? ""), token = String(fd.get("token") ?? "");
  if (!verifyPayToken("invoice", id, token)) return;
  const response = fd.get("action") === "accept" ? "accepted" : "declined";
  const name = String(fd.get("name") ?? "").trim().slice(0, 200);
  if (response === "accepted" && !name) return;
  const { data } = await supabaseAdmin().from("invoices")
    .update({ response, response_name: name || "the client", responded_at: new Date().toISOString() })
    .eq("id", id).eq("kind", "estimate").is("response", null).in("status", ["draft", "sent"]).select("workspace_id,number,amount_gbp").maybeSingle();
  if (data) {
    await notifyOwner(data.workspace_id, `Estimate ${data.number} ${response}`, `${name || "The client"} ${response} estimate ${data.number}.${response === "accepted" ? " Open it in the CRM to convert it to an invoice." : ""}`);
    await logActivity(data.workspace_id, "client", `estimate ${response}`, "invoice", id, data.number);
  }
  revalidatePath(`/f/invoice/${id}`);
}
