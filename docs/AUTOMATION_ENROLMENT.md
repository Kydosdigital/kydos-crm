# Atomic automation enrolment

All known service-role insert entry points (trigger, automation enrol step, list/bulk actions and MCP) now call one service-only RPC. A transaction-level advisory lock serializes requests for a workspace, automation and contact. The RPC validates ownership and active state; manual/no-context enrolments skip any existing active run, booking-context enrolments skip the same active booking while allowing distinct bookings. Noisy events suppress repeat enrolment within 24 hours. List enrolment refuses incomplete or above-500 audiences without partially enrolling. No existing records are changed by the migration.

## Limitations and release gate
- This prevents concurrent duplicates for updated application paths, not historical duplicates, provider webhook replay after completed non-noisy workflows, privileged code bypassing the RPC, or contact merges that can consolidate two active runs. Audit historic active duplicates read-only and independently review merge behaviour before release. No cleanup is automatic.
- Drain old workers and application versions before enabling the new migration-dependent paths. Deploy only after migration ledger reconciliation, independent QA and explicit founder approval.
- Actual two-session disposable PostgreSQL tests cover concurrent creation, role grants, daily dedupe, booking ownership and distinct booking semantics. Mocked application tests exercise delegation.
