# Dedicated synthetic workspace acceptance plan (not executed)

## Decision and scope

One live Kydos CRM deployment is the intended product. After independent QA and founder authorisation of the coordinated release, use a dedicated synthetic QA workspace in that CRM for signed-in acceptance. Do not restore the inactive hosted staging project or create a second public testing CRM. Disposable, isolated CI databases and Auth/Storage fixtures remain mandatory for destructive/fault-injection and provider-free tests. They are not customer-facing deployments.

The existing STAGING_UAT.md seed is bound to the previous staging project; **never run that seed on the live database**. This plan supersedes that workflow for signed-in acceptance, not the safety boundaries for recovery rehearsals. A second temporary synthetic boundary workspace is proposed solely to exercise tenant isolation. Obtain approval for both exact workspace UUIDs before creating them. Never use real customer records as the negative tenant.

## Before touching the live CRM (all gates currently outstanding)

1. Record the exact independently reviewed integration commit, complete successful CI and PR dependencies. PR #66 (MCP authentication) is independently owned and must be reviewed/integrated or explicitly deferred by the founder; do not silently overwrite it. Check main for new changes.
2. Re-inventory the hosted migration ledger, schema objects, storage buckets, constraints/ACLs, worker schedules and aggregate active-run counts, read-only. Reconcile numbered source migrations 0028–0045 with timestamped hosted ledger; do not blindly replay old migrations. Verify provider-specific schemas and all prior approved fixes.
3. Review the coordinated application/schema deployment, old-worker drain, backup and forward-fix procedure with independent QA. Do not attempt destructive rollback on the live database. Keep the existing scheduler paused until the migration and application versions agree, then verify before resuming.
4. Confirm all pilot flags remain off: KYDOS_SELF_SIGNUP_ENABLED, EMAIL_CAMPAIGN_PILOT_MODE, AGENT_AUTO_SEND_MODE, media cleanup apply, Meta publishing and connection flags. Keep production workspace integration configuration unchanged. Provider calls require separately approved test credentials, test recipients and a test window.
5. Create the approved dedicated workspace with a unique synthetic name/slug. Set agent mode off, daily digest false, email/SMS/WhatsApp sender fields null, no connected Outlook/Meta accounts, no payments, no active automation, no scheduled send, no external webhook. Do not rely on these workspace properties alone to guarantee no global-provider traffic; keep provider-facing controls disabled and check server configuration.
6. Create controlled Auth identities via supported Auth admin workflows, assign only approved membership. Use test-owned inboxes for Auth receipt tests and reserved example.invalid/.test addresses for CRM contacts. No reused customer passwords or tokens. Never publish identities or contact data to evidence files.
7. Create the QA boundary workspace with the same no-sender restrictions. Verify both workspace IDs, exact membership and absence of other workspace membership for test actors. No access to live customer data.
8. Define an independent tester, date, build SHA, workspace UUIDs, named test case, expected/observed result, evidence link, and owner for each failed test. No screenshots with secrets or customer data. CI is engineering evidence, not acceptance.

## Signed-in acceptance matrix

All cases are **Not run**. Only change that status on actual evidence. Outbound-provider cases require the separate approved provider phase below.

| Case | Actor / path | Expected result |
| --- | --- | --- |
| QA-001 | Owner and staff sign in, switch workspace | Correct role, no leakage; authorisation survives refresh; revoked membership loses access |
| QA-002 | Client portal | Only allowed views; staff/admin actions and exports denied |
| QA-003 | Separate boundary actor, foreign object IDs | No cross-workspace read, write, attachment, schedule, enrolment or provider action |
| QA-004 | Contacts, notes, tags, tasks, pipelines | CRUD works; duplicate handling and merge/delete behaviour correct, no orphaned queued recipient |
| QA-005 | Automations | Exact matching trigger, state progression, pause/resume, retry fencing; two date triggers with different custom fields enrol only matching contacts |
| QA-006 | Broadcast, pilot disabled | Configured workspace cannot fall back to legacy email; enabled state not tested against actual customers |
| QA-007 | Smart-list preview and queue states | Literal search, unsupported engagement state denied, tenant and changed-list checks; cancellation and stop controls visible |
| QA-008 | Agent drafts | Edit/save, reject, approve controls; rejected/sent/unknown cannot be reopened; paused auto-dispatch warning |
| QA-009 | Social Studio | Synthetic upload/ready/attach, interrupted upload rejected, approval views scoped, no publishing |
| QA-010 | Mobile signed-in journeys | Navigation, forms, errors, responsive layout and real keyboard access |
| QA-011 | Auth email | Controlled test inbox receives confirmation/reset/invitation as applicable; no public signup toggle before approval |
| QA-012 | Read-only monitoring | Audit counts accurate and no unexpected live-workspace writes; logs contain no secret/contact content |

## Provider-specific acceptance (separate approval)

Use an explicitly approved test-only sending identity and controlled inbox/phone/social destination. Do not use example.invalid to claim receipt or send actual messages. Configure only the exact QA workspace pilot, no live customer cohort. Verify rate limits, consent, opt-out, expected provider receipt, timeout/unknown quarantine, scheduler emergency stop, and cost ceilings. Destructive and forced-failure cases stay in disposable CI unless independently approved with an isolated provider sandbox. Actual provider tests for Stripe, Resend, Outlook, Twilio and Meta are individually gated. Do not enable recurrence, engagement-state campaign filters or AI auto-send just to complete the matrix. Agent auto-send distinct-draft deduplication remains a blocker.

## Evidence, release decision and exit

- Independent QA signs off the exact end-to-end matrix and source dependencies; the founder separately approves activation and GHL cutover.
- Report outstanding conditions and any excluded scope, never interpret draft PRs as live availability.
- Reconfirm all flags, workspace membership, pending jobs and monitoring after the test window. Disable pilot dispatch and cancel only identified synthetic queues, reconcile unknown outcomes before replacements. Retain evidence without sensitive data.
- No migration, workspace creation, credential change, provider call, staging restoration or cutover is authorised by this document.
