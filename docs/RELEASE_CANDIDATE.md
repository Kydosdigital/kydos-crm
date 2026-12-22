# Kydos CRM combined release candidate (draft only)

The combined branch layers the Social Studio work (#50, #56, #57) on the core integration (#58–#62). No independent QA branches have been merged or rewritten. All original Social Studio files are copied from the latest approved-for-development branch head; the only overlapping app source is app/actions.ts. Its savePost action now uses the atomic media RPC while preserving the core tenant filters, honest feedback, and enrolment/campaign changes. Added signed-out guards for Social Studio scheduled routes.

## Release path
1. Independently review the combined PR and each source workstream. Resolve all failed checks; do not treat CI as acceptance.
2. Use the read-only hosted inventory in docs/QA_INTEGRATION.md, and recheck the ledger, schema, grants, existing active runs and schedules. Hosted SQL is timestamped while repository historical source migrations use numbered filenames. A reconciled release plan must not replay legacy SQL or activate the paused hosted staging project.
3. Reconcile and apply the new schema in an explicitly authorised controlled rollout: core 0028–0044 followed by Social Studio timestamped migrations. Do not split claim migration and execution code across active worker versions. Pause and drain all old schedulers before release; independently verify forward-fix and rollback contingencies.
4. Keep self-signup and every media/Meta/email pilot flag disabled on the live CRM. No actual Meta or Resend sends, scheduled publishing, broad cleanup or GoHighLevel cutover until dedicated-workspace acceptance.
5. Test on a dedicated synthetic workspace inside the intended CRM with independently approved identities and provider sandbox/test assets. Test every core contact, automation, campaign and client-sharing workflow; verify tenant RLS and roles, mobile authenticated experience and provider receipts; no real customers.
6. Founder release approval, monitoring, alert thresholds, rate/quotas and support ownership required. Only then consider controlled pilot or GHL migration.

## Test gates
The stacked follow-ups add default-closed webhook egress, smart-list email and atomic date-trigger processing. Date-trigger processing is scoped to the matching automation, London-local, capped at 500 contacts per automation and five automations per sweep; failed batches roll back and retry after ten minutes. No catch-up replay is automatic after a missed calendar day. Full CI typecheck, lint, regression and build; signed-out desktop/mobile browser tests; core real PostgreSQL migration/concurrency/queue and enrolment tests; Social Studio real PostgreSQL checks; isolated real Supabase Auth/Storage test. Each suite runs only on synthetic data. Independent QA, actual provider approval and authenticated workflow acceptance remain outstanding.

Known gaps: historical duplicate handling and contact merge races, external provider exactly-once guarantees, SMS/WhatsApp/recurring and engagement-state queue parity, outbound webhook configuration validation, signed-in end-to-end tests, actual Meta account/permission/privacy approval, deliverability and campaign rate limiting. These are not silently waived.
