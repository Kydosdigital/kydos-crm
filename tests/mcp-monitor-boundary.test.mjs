import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const route = readFileSync("app/api/mcp-monitor/route.ts", "utf8");

test("monitor MCP requires its own Bearer secret and does not accept URL keys", () => {
  assert.match(route, /process\.env\.MCP_MONITOR_READONLY_KEY/);
  assert.match(route, /configured\.length < 32/);
  assert.match(route, /configured === writeKey/);
  assert.match(route, /header\.startsWith\("Bearer "\)/);
  assert.match(route, /timingSafeEqual\(provided, expected\)/);
  assert.doesNotMatch(route, /searchParams\.get\("key"\)/);
});

test("monitor MCP tenant is fixed by server config, never user arguments", () => {
  assert.match(route, /process\.env\.MCP_WORKSPACE_SLUG/);
  assert.match(route, /\.eq\("slug", slug\)/);
  assert.match(route, /\.eq\("workspace_id", wsId\)/);
  assert.match(route, /\.eq\("contact_id", contact_id\)/);
});

test("monitor tool surface is read only and never changes unread state", () => {
  const names = [...route.matchAll(/server\.registerTool\("([^"]+)"/g)].map(x => x[1]);
  assert.deepEqual(names, ["list_inbound_replies", "read_contact_conversation", "inbox_unread_counts"]);
  assert.doesNotMatch(route, /\.insert\(|\.upsert\(|\.update\(|\.delete\(|\.rpc\(/);
  assert.doesNotMatch(route, /sendEmail|sendWhatsApp|sendFromOutlook/);
});

test("monitor enforces bounded queries and no-cache response", () => {
  assert.match(route, /\.max\(50\)/);
  assert.match(route, /\.max\(100\)/);
  assert.match(route, /"private, no-store"/);
  assert.match(route, /return new Response\("Unauthorized"/);
});
