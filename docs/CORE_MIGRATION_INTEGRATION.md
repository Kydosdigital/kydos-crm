# Core CRM integration release gate

This branch integrates #58 plus the source migration chain from #23, #35 and #33, the Stripe dedupe handler from #23, and a merged atomic automation runner. It leaves independent QA branches untouched. No hosted database migration or provider delivery is performed.

## Canonical source order

| Migrations | Source | Purpose |
| --- | --- | --- |
| 0028–0034 | #23 | Stripe event/retainer deduplication |
| 0035–0037 | #35 | Non-sending campaign queue and tenant integrity |
| 0038 | #33 | Atomic automation claims |
| 0039 | new | Browser write restriction and explicit service grants |

The existing timestamped KD-026 migration is already in main. Source order is not proof of the hosted migration ledger. Staging records an equivalent historical KD-107 migration under a different name, alongside a distinct Stripe 0034 migration. Do not rewrite migration history, restore the inactive staging project, or blindly replay old migrations. Inventory live objects and migration history read-only first, reconcile SQL equivalence and permissions with independent QA, and agree a migration/release plan.

## Tests

CI creates a disposable PostgreSQL database with a limited schema fixture. The exact 0028–0039 source migrations are applied. Two separate PostgreSQL sessions contend with the first transaction holding the row lock; only one may claim. Assertions check expiry quarantine, paused and mismatched-workspace automation exclusion, browser/service privileges, Stripe replay, campaign audience above 90, queue bound and tenant protection. Mocked runtime tests cover failed messages, lost claims, and fenced transitions. This is not full hosted Supabase or real provider validation.

## Release controls

- Deploy migration and claim-aware code as one coordinated change; old workers do not honour the new claim tokens. Pause scheduling and drain existing workers first. No fallback to unclaimed execution.
- A lease is a concurrency fence, not end-to-end exactly-once provider delivery. Interrupted/ambiguous sends must be reconciled manually and never automatically replayed.
- A pause is resumable; a run claimed immediately before the pause releases without advancing. A provider call already in flight cannot be recalled.
- Existing concurrent duplicate *enrolment* remains a separate risk; do not equate claiming a run with guaranteeing a contact has only one run. Booking-specific enrolments need an explicit deduplication policy and legacy duplicate assessment.
- Campaign foundation is non-sending. Immediate/scheduled legacy sends still require replacement and consent rechecks. No customer sends.
- Independent QA and founder release approval remain mandatory before production.
