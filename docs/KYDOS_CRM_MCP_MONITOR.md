# Kydos CRM read-only inbox monitoring MCP

## Goal
Connect ChatGPT directly to the **Kydos CRM inbox**, not Gmail or Outlook as a second inbox. Channels such as WhatsApp and email must be delivered and persisted to `public.messages` by the CRM's own verified inbound webhooks or sync jobs first.

## Endpoint
`https://kydos-crm-kydosdigitals-projects.vercel.app/api/mcp-monitor` uses stateless Streamable HTTP MCP. Tools:
- `list_inbound_replies`, with workspace-scoped latest or unread inbound messages, channel and since filters
- `read_contact_conversation`, restricted to contacts in the monitored workspace
- `inbox_unread_counts`, channel totals, capped when there are more than 10,000 unread rows

Read tools **do not mark messages read, update contacts, create drafts, or send emails/WhatsApp**.

## Safety and release checklist
1. Run CI and security review. The route is **fail-closed** until a fresh strong secret is installed as `MCP_MONITOR_READONLY_KEY` in Vercel; at least 32 characters, distinct from `MCP_API_KEY`.
2. Set `MCP_WORKSPACE_SLUG=kydos-digital`. The workspace is fixed by server configuration, never accepted from the MCP client. Never put an API key in a URL or the GitHub repository.
3. After protected merge and deploy, confirm HTTP 401 without Bearer header; HTTP 503 for missing workspace when authorised; and run authenticated MCP initialize/list-tools/replies in a controlled test with no real sends.
4. Add the HTTPS endpoint as a **custom MCP connector** in the user's ChatGPT workspace, if that surface supports a Bearer/API-key remote MCP configuration. This connection requires the user's approval and connector setup; code deployment by itself does not give ChatGPT access.
5. Security review existing `/api/mcp` separately, because its `MCP_API_KEY` permits writes, contacts, opportunities and sending email. Never reuse the broad key with the monitoring connector.
6. Confirm Meta's WhatsApp webhook is signature-validated, subscribed, and successfully persists inbound replies. Production currently lacks `WHATSAPP_TOKEN` and `WHATSAPP_WABA_ID`; do not claim WhatsApp live.
7. Confirm inbound mail addressed to `stephen@kydosdigital.com` reaches Kydos CRM's `messages` table. Resend delivered/bounce webhooks are not inbound email ingestion; an inbound provider or mailbox sync must be configured. Outgoing mail must also be sent from an actually verified sender domain with replies routed back into Kydos CRM.
8. Monitor the CRM source of truth using a recurring, consented schedule. The MCP endpoint supports reads only, not autonomous background work by itself. Keep human approval for all sends.

## Verifications not yet completed
Custom ChatGPT connector connection, Vercel secret, read-only UAT, live WhatsApp inbound, custom-domain sender `stephen@kydosdigital.com` verification, email reply ingestion, and a production scheduled monitor.
