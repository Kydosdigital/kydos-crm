import assert from "node:assert/strict";
import test from "node:test";
import { GOOGLE_SHEETS_SCOPES, googleAuthorization } from "../lib/google-workspace-oauth.ts";
import { MAX_SHEET_LEADS, sheetLeads } from "../lib/sheets-leads.ts";

const normalizePhone = (value) => value.replace(/^0/, "+44").replaceAll(" ", "");

test("Sheets preview normalizes identities and flags matching email or phone within the worksheet", () => {
  const result = sheetLeads([
    [" Full Name ", "Email Address", "Phone Number", "Company_Name"],
    ["Test Lead", "Lead@example.com", "07700 900123", "Example"],
    ["Same Email", "LEAD@EXAMPLE.COM", ""],
    ["Same Phone", "", "+447700900123"],
    [""],
    ["Malformed", "other@example.com", "bad number"],
    ["Another Lead", "", "07700 900124"],
  ], normalizePhone);
  assert.deepEqual(result.rows, [
    { row_number: 2, first_name: "Test", last_name: "Lead", email: "lead@example.com", phone: "+447700900123", company: "Example" },
    { row_number: 7, first_name: "Another", last_name: "Lead", email: null, phone: "+447700900124", company: null },
  ]);
  assert.deepEqual(result.duplicates, [3, 4]);
  assert.deepEqual(result.invalid, [6]);
});

test("Sheets preview requires an identity column and limits the import batch", () => {
  assert.throws(() => sheetLeads([["Name"], ["Unknown"]], normalizePhone), /Email or Phone/);
  assert.throws(() => sheetLeads(Array.from({ length: MAX_SHEET_LEADS + 2 }, () => ["Email"]), normalizePhone), /500/);
});

test("Sheets authorization requests only file-specific access", () => {
  const { url } = googleAuthorization({ clientId: "test", redirectUri: "https://example.com/callback" }, GOOGLE_SHEETS_SCOPES);
  assert.equal(url.searchParams.get("scope"), "https://www.googleapis.com/auth/drive.file");
  assert.equal(url.searchParams.has("include_granted_scopes"), false);
});
