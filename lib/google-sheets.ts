import { supabaseAdmin } from "./supabase/admin";
import {
  decryptGoogleToken, encryptGoogleToken, googleToken, googleWorkspaceConfig, GOOGLE_SHEETS_SCOPES, requestGoogle,
} from "./google-workspace-oauth";
import { MAX_SHEET_LEADS } from "./sheets-leads";

const API = "https://sheets.googleapis.com/v4/spreadsheets";
const FILE_ID = /^[A-Za-z0-9_-]{10,150}$/;

export function googlePickerConfig() {
  const appId = googleWorkspaceConfig()?.clientId.match(/^\d+/)?.[0];
  const key = process.env.GOOGLE_PICKER_API_KEY;
  return appId && key ? { appId, key } : null;
}

export async function googleSheetsConnected(workspaceId: string, userId: string) {
  if (!googlePickerConfig()) return false;
  const { data, error } = await supabaseAdmin().from("google_sheets_connections")
    .select("workspace_id").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Could not check Google Sheets connection.");
  return !!data;
}

export async function sheetsAccessToken(workspaceId: string, userId: string) {
  const config = googleWorkspaceConfig();
  if (!config || !googlePickerConfig()) throw new Error("Google Sheets needs setup.");
  const db = supabaseAdmin();
  const result = await db.from("google_sheets_connections").select("refresh_token_enc")
    .eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  if (result.error || !result.data) throw new Error("Connect Google Sheets first.");
  const stored = result.data.refresh_token_enc;
  const purpose = `${workspaceId}:${userId}:sheets`;
  const refresh_token = decryptGoogleToken(config.key, purpose, stored);
  const token = await googleToken(config, { grant_type: "refresh_token", refresh_token });
  if (!token.access_token || (token.scope && token.scope.trim() !== GOOGLE_SHEETS_SCOPES[0])) {
    throw new Error("Reconnect Google Sheets to grant file-specific access.");
  }
  if (token.refresh_token && token.refresh_token !== refresh_token) {
    const update = await db.from("google_sheets_connections").update({
      refresh_token_enc: encryptGoogleToken(config.key, purpose, token.refresh_token),
    }).eq("workspace_id", workspaceId).eq("user_id", userId).eq("refresh_token_enc", stored);
    if (update.error) throw new Error("Could not save renewed Google Sheets credentials.");
  }
  return token.access_token;
}

export async function sheetTabs(token: string, id: string) {
  if (!FILE_ID.test(id)) throw new Error("Choose a Google spreadsheet.");
  const data = await requestGoogle<{ properties?: { title?: string }; sheets?: { properties?: { title?: string; hidden?: boolean } }[] }>(
    API + "/" + id + "?fields=properties(title),sheets(properties(title,hidden))",
    { headers: { Authorization: "Bearer " + token } },
  );
  const tabs = (data.sheets ?? []).flatMap(({ properties }) => properties?.title && !properties.hidden ? [properties.title] : []);
  return { title: data.properties?.title ?? "Spreadsheet", tabs };
}

export async function sheetValues(token: string, id: string, tab: string) {
  if (!FILE_ID.test(id) || !tab || tab.length > 100) throw new Error("Choose a worksheet.");
  const range = "'" + tab.replaceAll("'", "''") + "'!A1:AZ" + (MAX_SHEET_LEADS + 2);
  const data = await requestGoogle<{ values?: string[][] }>(
    API + "/" + id + "/values/" + encodeURIComponent(range) + "?valueRenderOption=FORMATTED_VALUE",
    { headers: { Authorization: "Bearer " + token } },
  );
  return data.values ?? [];
}

export type SheetCell = string | number;
export type ReportTab = { title: string; rows: SheetCell[][] };

export async function createReportSheet(token: string, title: string, tabs: ReportTab[]) {
  const data = await requestGoogle<{ spreadsheetId?: string }>(API + "?fields=spreadsheetId", {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      properties: { title },
      sheets: tabs.map(({ title: tabTitle, rows }) => ({
        properties: { title: tabTitle, gridProperties: {
          rowCount: Math.max(2, rows.length), columnCount: Math.max(1, rows[0]?.length ?? 0), frozenRowCount: 1,
        } },
        data: [{ rowData: rows.map((row) => ({ values: row.map((value) => ({
          userEnteredValue: typeof value === "number" ? { numberValue: value } : { stringValue: value },
        })) })) }],
      })),
    }),
  });
  if (!data.spreadsheetId || !FILE_ID.test(data.spreadsheetId)) throw new Error("The report result could not be confirmed.");
  return "https://docs.google.com/spreadsheets/d/" + data.spreadsheetId + "/edit";
}
