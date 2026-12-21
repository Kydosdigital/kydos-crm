# Independent QA integration (draft)

This branch includes the code from QA #53 (mobile app shell), #54 (public local Playwright suite, unit coverage, CI, engineering checklist and email branding), and #55 (Twilio and Stripe signature checks), on top of #61. Original branches and QA evidence remain intact. The baseline engineering checklist is historic, not current release sign-off.

## Safety boundary
The CI Playwright runner is restricted to a local production build with an unreachable loopback Supabase URL, synthetic credentials, no real provider calls and the email pilot disabled. Only public signed-out scenarios execute. The original preview workflow and signed-in staging suite in #54 are deliberately excluded: the existing hosted staging project is inactive, and a preview URL or existing live CRM must never be used for unattended mutating tests. Add a dedicated isolated Auth/Storage/database fixture and explicit workspace checks before running a signed-in journey. No separate hosted customer-facing testing site is proposed.

Added regressions for the new email pilot scheduler authorization and exact fail-closed Twilio responses. Broadcast layout also stacks on narrow displays. Signed-in mobile layout and actual testing workspace still need independent QA.

## Read-only production rollout inventory (21 Dec 2026)
The active hosted project lists 28 migration records: the original 27 schema migrations and the timestamped KD-026 workspace-admin guard. The new Stripe/campaign tables, atomic claim fields and tested new RPCs were absent. The aggregate query returned zero active automation runs, zero duplicate active enrolment groups, zero scheduled/sending broadcasts at the time of inspection. Recheck immediately before any future release. The existing staging project remains inactive and was not restored. No hosted writes or migrations were performed.

## Release boundary
Do not merge/deploy without the founder and independent QA. Reconcile the canonical numbered repository SQL with the timestamped hosted ledger; do not blindly push out-of-order migrations. Drain/disable all legacy scheduling workers before applying the coordinated migration and application release. Keep all pilot flags off, confirm rollback/forward-fix and backups, and validate using a dedicated synthetic workspace before enabling a pilot. The Social Studio stack (#50/#56/#57) is not yet merged into this core stack.
