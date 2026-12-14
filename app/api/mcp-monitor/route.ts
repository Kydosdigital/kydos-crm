import { timingSafeEqual } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { supabaseAdmin } from "@/lib/supabase/admin";

// Separate READ-ONLY credential. The existing /api/mcp key grants write access and
// must never be reused for a monitoring integration.
export const maxDuration = 60;
export const dynamic = "force-dynamic";
const jsonText = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data) }],
});

function authorised(req: Request) {
  const configured = process.env.MCP_MONITOR_READONLY_KEY;
  const writeKey = process.env.MCP_API_KEY;
  const header = req.headers.get("authorization") ?? "";
  if (!configured || configured.length < 32 || configured === writeKey || !header.startsWith("Bearer ")) return false;
  const provided = Buffer.from(header.slice(7));
  const expected = Buffer.from(configured);
  return provided.length === expected.length && timingSafeEqual(provided, expected);
}

async function getWorkspaceId() {
  // The monitored tenant must be explicitly configured, never selected from
  // a caller argument, request header, or untrusted cookie.
  const slug = process.env.MCP_WORKSPACE_SLUG;
  if (!slug) throw new Error("MCP monitoring workspace not configured");
  const { data, error } = await supabaseAdmin().from("workspaces")
    .select("id").eq("slug", slug).maybeSingle();
  if (error || !data) throw new Error("MCP monitoring workspace unavailable");
  return data.id as string;
}

function buildServer() {
  const server = new McpServer({ name: "kydos-crm-inbox-monitor", version: "1.0.0" });
  const db = supabaseAdmin();

  server.registerTool("list_inbound_replies", {
    description: "Read inbound email, WhatsApp, SMS and social replies already ingested into this Kydos CRM workspace. Does not mark messages read or send replies.",
    inputSchema: {
      limit: z.number().int().min(1).max(50).default(25),
      unread_only: z.boolean().default(true),
      channel: z.enum(["email", "whatsapp", "sms", "messenger", "instagram"]).optional(),
      since: z.string().datetime({ offset: true }).optional(),
    },
  }, async ({ limit, unread_only, channel, since }) => {
    const wsId = await getWorkspaceId();
    let query = db.from("messages")
      .select("id,contact_id,channel,subject,body,created_at,read_at,provider_id")
      .eq("workspace_id", wsId).eq("direction", "in")
      .order("created_at", { ascending: false }).limit(limit);
    if (unread_only) query = query.is("read_at", null);
    if (channel) query = query.eq("channel", channel);
    if (since) query = query.gte("created_at", new Date(since).toISOString());
    const { data, error } = await query;
    if (error) return jsonText({ ok: false, error: "Could not read inbound messages" });
    return jsonText({ ok: true, replies: data ?? [] });
  });

  server.registerTool("read_contact_conversation", {
    description: "Read a single contact's messages in this CRM workspace, without marking any reply as read.",
    inputSchema: {
      contact_id: z.string().uuid(),
      limit: z.number().int().min(1).max(100).default(40),
    },
  }, async ({ contact_id, limit }) => {
    const wsId = await getWorkspaceId();
    const { data: contact } = await db.from("contacts")
      .select("id,first_name,last_name,email,phone")
      .eq("workspace_id", wsId).eq("id", contact_id).maybeSingle();
    if (!contact) return jsonText({ ok: false, error: "Contact not found in monitored workspace" });
    const { data, error } = await db.from("messages")
      .select("id,channel,direction,subject,body,status,created_at,read_at")
      .eq("workspace_id", wsId).eq("contact_id", contact_id)
      .order("created_at", { ascending: false }).limit(limit);
    if (error) return jsonText({ ok: false, error: "Could not read conversation" });
    return jsonText({ ok: true, contact, messages: data ?? [] });
  });

  server.registerTool("inbox_unread_counts", {
    description: "Count unread inbound messages already stored in the Kydos CRM inbox, grouped by channel.",
    inputSchema: {},
  }, async () => {
    const wsId = await getWorkspaceId();
    const { data, error } = await db.from("messages")
      .select("channel").eq("workspace_id", wsId).eq("direction", "in")
      .is("read_at", null).limit(10000);
    if (error) return jsonText({ ok: false, error: "Could not read unread counts" });
    const counts: Record<string, number> = {};
    for (const item of data ?? []) counts[item.channel] = (counts[item.channel] ?? 0) + 1;
    return jsonText({ ok: true, counts, capped: (data?.length ?? 0) >= 10000 });
  });

  return server;
}

async function handle(req: Request) {
  if (!authorised(req)) return new Response("Unauthorized", {
    status: 401, headers: { "Cache-Control": "no-store", "WWW-Authenticate": 'Bearer realm="kydos-crm-monitor"' },
  });
  if (!process.env.MCP_WORKSPACE_SLUG) return new Response("Workspace unavailable", { status: 503 });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await buildServer().connect(transport);
  const response = await transport.handleRequest(req);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export const POST = handle;
export const GET = handle;
export const DELETE = handle;
