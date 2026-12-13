import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync("app/api/mcp/route.ts", "utf8");
const section = (name, next) => {
  const start = src.indexOf(`server.registerTool("${name}", {`);
  const end = src.indexOf(`server.registerTool("${next}", {`, start + 1);
  assert.ok(start >= 0 && end > start, `${name} registration exists`);
  return src.slice(start, end);
};

test("CRM MCP inbox monitoring is read-only and limited to email and WhatsApp", () => {
  const t = section("inbox_replies", "inbox_conversation");
  assert.match(t, /server\.registerTool\("inbox_replies"/);
  assert.match(t, /\.eq\("workspace_id", ws\.id\)/);
  assert.match(t, /\.eq\("direction", "in"\)/);
  assert.match(t, /\.in\("channel", \["email", "whatsapp"\]\)/);
  assert.match(t, /\.gte\("created_at", since_iso\)/);
  assert.match(t, /limit: z\.number\(\)\.int\(\)\.min\(1\)\.max\(50\)/);
  assert.match(t, /\.eq\("workspace_id", ws\.id\)\.in\("id", ids\)/);
  assert.doesNotMatch(t, /\.update\(|\.insert\(|\.delete\(|sendEmail\(|sendSms\(/);
});

test("CRM MCP conversation requires contact membership in configured workspace", () => {
  const t = section("inbox_conversation", "engagement_report");
  assert.match(t, /contact_id: z\.string\(\)\.uuid\(\)/);
  assert.match(t, /\.eq\("workspace_id", ws\.id\)\.eq\("id", contact_id\)\.maybeSingle\(\)/);
  assert.match(t, /if \(!contact\) return text\(/);
  assert.match(t, /\.eq\("workspace_id", ws\.id\)\.eq\("contact_id", contact_id\)/);
  assert.match(t, /limit: z\.number\(\)\.int\(\)\.min\(1\)\.max\(50\)/);
  assert.doesNotMatch(t, /\.update\(|\.insert\(|\.delete\(|sendEmail\(|sendSms\(/);
});

test("existing MCP tools and bearer authentication remain present", () => {
  assert.match(src, /server\.registerTool\("recent_messages"/);
  assert.match(src, /server\.registerTool\("agent_drafts"/);
  assert.match(src, /server\.registerTool\("send_email"/);
  assert.match(src, /timingSafeEqual\(a, b\)/);
  assert.match(src, /if \(!authorised\(req\)\) return new Response\("Unauthorized", \{ status: 401 \}\)/);
});
