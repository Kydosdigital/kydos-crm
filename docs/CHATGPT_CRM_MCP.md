# Kydos CRM as the ChatGPT communications source

Status: **Foundation under review; not connected to ChatGPT yet.** Keep all communication data and outbound actions in Kydos CRM.

## Existing application infrastructure
- Production MCP transport: `https://kydos-crm-kydosdigitals-projects.vercel.app/api/mcp`.
- Existing MCP is secured with `MCP_API_KEY` (static bearer or, historically, query-string key) and currently scopes its operations to `MCP_WORKSPACE_SLUG`. Treat this as **legacy server-to-server authentication**, not a public ChatGPT plugin login. Never put a key in a URL, chat, repository, or other user-facing surface.
- The CRM already stores conversations in `public.messages` and links them to `public.contacts`, both using `workspace_id`.
- The inbox page shows email, WhatsApp and other channels. It is a presentation layer over CRM message records, not an email service.
- This PR adds `inbox_replies` and `inbox_conversation` tools to the MCP endpoint. Both are **read-only** and scoped by workspace. `inbox_replies` supports an inclusive `since_iso` timestamp, a channel filter, and bounded results. De-duplicate by message ID when checking intervals. Neither tool marks messages read or sends them.
- The existing `recent_messages` tool remains available, but does not distinguish replies needing attention and should not be treated as a background polling service.

## ChatGPT connection remains a separate security milestone
OpenAI's current custom MCP plugin documentation: https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt and https://developers.openai.com/plugins/build/auth

ChatGPT custom plugins support OAuth or unauthenticated MCP tools, **not manually pasted arbitrary API keys**. Customer CRM data must **never** be made unauthenticated simply to connect it.

Before adding the MCP URL in ChatGPT Plugins > Add custom MCP server:
1. Implement and independently review an OAuth 2.1 authorization-code + PKCE flow with supported client registration (DCR or Client ID Metadata Documents), protected-resource metadata, least-privilege scopes and token expiry/revocation. Bind the authenticated user to a verified workspace membership **on every call**, rather than trusting caller-supplied workspace IDs or a static global workspace key.
2. Separate read `inbox:read` scope from `drafts:write` and `messages:send` scopes. Require explicit user approval for outbound email, WhatsApp messages, campaigns, role changes, template submission and other external actions. Apply audits and rate limits.
3. Phase out query-string MCP credentials with a compatibility rollout and key rotation. Avoid disrupting an existing connected client until its auth method is migrated.
4. Verify host tools, OAuth reconnect and multi-workspace access denial in a synthetic test workspace. Publish only after approval and UAT.
5. Optionally schedule recurring read-only inbox checks after live inbound transport is verified; a connected MCP app alone does not imply proactive background monitoring.

## Inbound communications must reach Kydos CRM
- **WhatsApp**: provision and verify the Meta WhatsApp Business Account, phone ID, long-lived scoped token and signed Meta webhook subscription. Test one authorised inbound reply; check a `messages` row with `channel=whatsapp`, `direction=in`, proper provider ID and workspace ID. Existing code has Meta Cloud API and Twilio paths; choose one operational route, don't send through both.
- **Email**: confirm ownership of `stephen@kydosdigital.com` and route sending and replies via an authorised provider **into the CRM**. This could use Microsoft Graph ingestion by the CRM, Gmail integration in the CRM, or an email-receiving webhook. ChatGPT should read the resulting CRM messages, **not monitor a provider mailbox**. Configure the CRM's `email_from` only after verification of the exact sending domain and reply transport. Historically verified Resend domain `social.kydosdigital.com` is **not proof** that `kydosdigital.com` apex is authorised as a From domain.
- **Current read-only evidence (13 Dec 2026)**: `Kydos Digital` workspace has no `mail_connections` record; `email_from` is `Kydos Digital <hello@social.kydosdigital.com>`; `reply_to` is unset; no inbound email or WhatsApp rows were present. No production provider credentials for WhatsApp template/message send were in the Vercel environment listing.
- Confirm message receipt, deduplication, status callbacks, opt-outs, consent and cross-tenant isolation before any customer outreach.

## Release checklist
- [ ] CI passes this PR's read-only MCP regression tests and ordinary CRM suite.
- [ ] No production deployment or customer sends until the PR is independently reviewed.
- [ ] OAuth-compatible ChatGPT connection and workspace RBAC audited and tested.
- [ ] CRM receives and displays a real authorised inbound WhatsApp test reply.
- [ ] CRM receives a real reply from an authorised test email addressed to the chosen sender.
- [ ] Sending identity `stephen@kydosdigital.com` is verified and correctly configured in CRM.
- [ ] Only then enable recurring CRM inbox monitoring with a defined notification cadence.
