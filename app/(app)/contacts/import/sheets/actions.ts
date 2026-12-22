"use server";

import { createHmac, timingSafeEqual } from "node:crypto";
import { revalidatePath } from "next/cache";
import { googlePickerConfig, sheetsAccessToken, sheetTabs, sheetValues } from "@/lib/google-sheets";
import { googleWorkspaceConfig } from "@/lib/google-workspace-oauth";
import { googleWorkspaceSession } from "@/lib/google-workspace-session";
import { toE164 } from "@/lib/messaging";
import { type LeadRow, sheetLeads } from "@/lib/sheets-leads";
import { supabaseAdmin } from "@/lib/supabase/admin";

type Result = { sheet_row: number; result: "new" | "duplicate" | "imported" };
type PreviewRow = { number: number; label?: string; status: "Ready" | "In the CRM" | "Duplicate in sheet" | "Invalid contact details" };

async function authorize(workspaceId: string) {
  const session = await googleWorkspaceSession();
  return session.ok && session.workspaceId === workspaceId ? session : null;
}

async function checkRows(workspaceId: string, rows: LeadRow[], write: boolean) {
  const { data, error } = await supabaseAdmin().rpc("process_google_sheet_leads", { p_workspace: workspaceId, p_rows: rows, p_write: write });
  if (error) throw new Error("Could not check CRM contacts.");
  return (data ?? []) as Result[];
}

function signPreview(userId: string, workspaceId: string, id: string, tab: string, values: string[][], readyRows: number[]) {
  const key = googleWorkspaceConfig()?.key;
  if (!key) throw new Error("Missing configuration.");
  return createHmac("sha256", key).update(JSON.stringify(["sheets-import", userId, workspaceId, id, tab, values, readyRows])).digest("hex");
}

const unauthorized = "Open this page as a workspace owner or admin, then try again.";
const accessError = "Could not access the spreadsheet. Reconnect Google Sheets or choose the file again.";

export async function pickerCredentials(workspaceId: string) {
  const session = await authorize(workspaceId);
  if (!session) return { error: unauthorized };
  const config = googlePickerConfig();
  if (!config) return { error: "Google Sheets setup is incomplete." };
  try {
    const token = await sheetsAccessToken(workspaceId, session.userId);
    return { config, token };
  } catch {
    return { error: "Reconnect Google Sheets and try again." };
  }
}

export async function loadSheetTabs(workspaceId: string, id: string) {
  const session = await authorize(workspaceId);
  if (!session) return { error: unauthorized };
  try {
    const token = await sheetsAccessToken(workspaceId, session.userId);
    const sheet = await sheetTabs(token, id);
    return sheet.tabs.length ? { sheet } : { error: "This spreadsheet has no visible worksheets." };
  } catch {
    return { error: accessError };
  }
}

export async function previewSheet(workspaceId: string, id: string, tab: string) {
  const session = await authorize(workspaceId);
  if (!session) return { error: unauthorized };
  let values: string[][];
  try {
    const token = await sheetsAccessToken(workspaceId, session.userId);
    values = await sheetValues(token, id, tab);
  } catch {
    return { error: accessError };
  }
  let leads;
  try {
    leads = sheetLeads(values, toE164);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Could not read the worksheet." };
  }
  try {
    const checked = new Map((await checkRows(workspaceId, leads.rows, false)).map((row) => [row.sheet_row, row.result]));
    const rows: PreviewRow[] = [
      ...leads.rows.map((row): PreviewRow => ({
        number: row.row_number,
        label: [row.email, row.phone].filter(Boolean).join(" · "),
        status: checked.get(row.row_number) === "new" ? "Ready" : "In the CRM",
      })),
      ...leads.duplicates.map((number): PreviewRow => ({ number, status: "Duplicate in sheet" })),
      ...leads.invalid.map((number): PreviewRow => ({ number, status: "Invalid contact details" })),
    ];
    rows.sort((a, b) => a.number - b.number);
    const readyRows = rows.filter((row) => row.status === "Ready").map((row) => row.number);
    return { rows, readyRows, proof: signPreview(session.userId, workspaceId, id, tab, values, readyRows) };
  } catch {
    return { error: "Could not check CRM contacts. Try again." };
  }
}

export async function importSheet(workspaceId: string, id: string, tab: string, readyRows: number[], proof: string) {
  const session = await authorize(workspaceId);
  if (!session) return { error: unauthorized };
  try {
    const token = await sheetsAccessToken(workspaceId, session.userId);
    const values = await sheetValues(token, id, tab);
    const expected = signPreview(session.userId, workspaceId, id, tab, values, readyRows);
    if (!/^[0-9a-f]{64}$/.test(proof) || !timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(proof, "hex"))) {
      return { error: "The worksheet changed. Preview it again before importing." };
    }
    const { rows, duplicates, invalid } = sheetLeads(values, toE164);
    const approved = new Set(readyRows);
    const result = await checkRows(workspaceId, rows.filter((row) => approved.has(row.row_number)), true);
    revalidatePath("/contacts");
    return { imported: result.filter((row) => row.result === "imported").length,
      duplicates: duplicates.length + rows.length - approved.size + result.filter((row) => row.result === "duplicate").length,
      invalid: invalid.length };
  } catch {
    return { error: "The import could not be confirmed. Preview again before retrying." };
  }
}
