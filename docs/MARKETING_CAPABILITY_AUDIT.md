# Marketing capability audit (Lead Engine requirements, 22 Dec 2026)
Scope: generic CRM tools; no campaign-specific template, contacts, offer prices or workflows created. Audit against combined candidate #71 and read-only live schema. Production ledger has 28 records through KD-026, not the new durable queue/claim migrations. Main has diverged with independent MCP auth change; reconcile before any release. Existing workflows are not modified.

| Requirement | Existing capability and remaining gap |
| --- | --- |
| Contact fields, tags, import | contacts/custom fields/CSV merge and consent note exist; CSV does not map custom fields or source/date/consent evidence individually. Need mapping, preview, duplicate conflict handling, channel consent and maintained suppression. |
| Workflows and approval | Linear waits, booking-relative waits, branch conditions, tasks, stages, enrolled state and paused presets exist. #0046 makes new automation draft by default, scopes reply/click and audience, adds supported tag transitions, due-step exit and fenced cleanup. Immediate cancellation of future waiting runs still pending; already in-flight calls cannot be recalled. Existing active workflows unchanged. |
| Tag events | #0046 wires manual tag edits and workflow add/remove atomically. Other intake paths still use their existing tag-added dispatch; CSV imports deliberately inert. |
| Email messages | Branded email, editable templates, signed open/click pixel and unsubscribe exist. Custom fallback syntax, reusable template reference in workflow, declared per-campaign UTM, send attribution and workspace-wide rate policy need work. |
| Trigger links | Existing signed click redirects and exact destination filters are useful for behaviour, not a safe positive/negative consent action: need explicit confirmation, scanner resistance and audited idempotent actions. |
| WhatsApp | Direct Meta template and text delivery, template management and inbound/status handlers exist; template language selection in workflow, provider approval check, quick replies, channel window enforcement, deduplication, workspace routing and consent controls need parity. #0046 extracts quick-reply labels for exact text trigger but does not create templates or call provider. |
| Booking | Cal.com webhook and reminder step types exist; booking host/provider config and actual email confirmations require QA. |
| Pipeline/tasks/alerts | Existing open opportunity moves/creation and tasks, owner email notification. Need explicit pipeline/stage selection, task due offsets, reliable in-app notification and scoped provider receipts. |
| Analytics | Engagement states and channel funnel exist, partial page-limited reads; campaign/step attribution, hot/cold scoping and complete smart-list audience needed. |
| Campaign scheduling | Durable tag and supported smart-list email draft pilot exists through #65. Recurrence, engagement-state audience, quotas and durable WhatsApp queue absent. |
| MCP | Existing tools can operate contacts/automations; full workflow CRUD/publish via API not verified. Independent MCP auth change in main must be reconciled. |

## Build order
1. Generic workflow controls, safe publication, cascading tag events and exit gates.
2. Marketing-friendly template variables and import mapping, consent/suppression model.
3. WhatsApp quick reply/template language/24-hour enforcement and replay safety.
4. Confirmed trigger links and attribution, booking/reply cancellation, task/notification parity.
5. Provider rate quotas, recurring and engagement-state queue support.
6. Signed-in test workspace acceptance and separate provider tests. All sends remain disabled until authorised.

## 0047 follow-up
Adds generic fallback syntax, exact saved-email-template references, durable message attribution for automated email, CSV source/date and configured custom-field mapping, and per-channel consent evidence. New imports default to opted out when channel confirmation is absent, while existing records retain opt-outs and explicit declines are honoured. WhatsApp opt-out is separate from SMS; legacy null values fall back to existing phone suppression. No sender or campaign data created. Full global suppression, import preview/row-error export, per-campaign attribution beyond automated email, and WhatsApp session enforcement still remain.

## 0048 follow-up
Verified Meta inbound timestamps now bound the free-text customer service window, and the configured provider phone ID and workspace must match. The same signed delivery cannot create duplicate inbound records or repeat STOP handling. The exact template name and language must be currently approved by Meta before a message is queued; supported quick reply buttons can be created and rendered with payloads. Dynamic URL buttons, media headers and named template parameters are not supported in this iteration. Automated WhatsApp messages require a durable outbound audit record and provider acknowledgement. No live provider calls were made in tests. Legacy inbound messages without verified timestamps do not reopen the free-text service window. Durable replay of event processing after receipt and deduplication of status events remain outstanding.

## 0049 follow-up
Admin-created workspace-scoped action links support a reusable [action: name] marker in email bodies, a configurable tag, optional audience tag, optional expiry and all-channel marketing opt-out. Individual links are signed against the actual outbound message. GET is read-only and action links bypass ordinary click redirects; a real form confirmation invokes the service-only redemption transaction, which checks tenant and message scope, expiry, audience and opt-out, and deduplicates by link/contact. Different offer cycles should use different link definitions. The action UI does not yet provide aggregate conversion analytics or editable definitions, and all-channel opt-out is represented by existing channel flags rather than an immutable suppression ledger. Actual email delivery and public confirmation in a deployed test environment still require acceptance testing.

## Sales follow-up controls
Workflow tasks can have due hours (zero means due immediately) and assignment to an eligible contact owner. Opportunity creation and stage movement can explicitly name a pipeline, which scopes stage lookup and open-opportunity handling to that pipeline. Exact name is required for the explicit selector; unknown/ambiguous names fail closed. Legacy steps without a pipeline retain their previous behaviour. Concurrent opportunity creation is not yet protected by a pipeline-specific atomic uniqueness rule. In-app alert persistence remains a separate gap.

Workspace notifications now persist owner/admin alerts, show unread counts and a shared reviewed state, and save email outcome separately. If email is not configured, the in-app alert still exists; SMS is not used. The page displays the most recent 100 notifications. Browser push, per-recipient read state, durable provider retry and immediate realtime delivery are not implemented. Provider emails are mocked in acceptance tests.

## Immediate reply and booking exits
The trigger dispatcher now transactionally stops configured waiting runs on `reply_received` or `booking_created`, including future scheduled steps; cleanup tags are removed through the same atomic tag transition function. It reloads membership before starting reply/booking follow-up workflows. Active provider claims are preserved because delivery may already be in progress, and the existing due-step guards still apply. A reply event lost after receipt but before dispatch requires the outstanding durable event outbox. No actual campaign enrolment performed.
