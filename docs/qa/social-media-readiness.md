# Social Studio upload readiness, draft release gate

PR #50. No production migration or cleanup is authorised by this change.

The readiness view compares the registered path, byte count and MIME to the actual Storage metadata. The browser no longer counts an upload as successful without that check. The library, planner, and approval previews use the same view. The direct post_media write path and the atomic post RPC both reject incomplete attachments. This checks stored metadata, not file content or malware.

## Independent database / browser acceptance (not yet run)

Use synthetic data only, in an isolated database prior to rollout. Before applying migrations, reconcile the staging migration ledger: this is an amendment of the third draft migration (20261221140000), which is not on the production ledger. If staging has already applied it, do not silently overwrite history; generate a forward migration.

- Owner/staff A uploads a permitted small image: view returns one matching asset, library lists it and planner attaches it.
- Metadata only, interrupted upload, wrong byte count, wrong MIME: no ready row, no selectable media or signed preview; direct post_media insert and create_post_with_media reject; no partial post remains.
- Invalid object path and MIME rejected at metadata registration. Direct storage uploads with no matching staff-owned row rejected.
- Staff A cannot access workspace B through view, direct attachment or signed URL. Client role cannot upload or attach. Test a staff user with membership in both workspaces for scope at application boundaries.
- Client approval link displays only completed media attached to that client's non-draft posts.
- Verify actual Storage metadata keys and type on a real upload; check security_invoker view permissions for authenticated and service_role.
- Test ambiguous upload response and failed verification, refresh, page navigation and expired signed URLs.

## Cleanup remains a separate release blocker

Incomplete registrations are deliberately retained, invisible to consumers. Do not delete Storage SQL rows (this leaves underlying files orphaned), or delete a registration while an upload may be in flight. Implement a stale-reservation state/lease, race-safe reconciliation and Storage API deletion of confirmed invalid objects, with dry-run metrics and retention. Never delete referenced assets or successful uploads. Require independent QA of concurrency, error/retry paths and cleanup scope before enabling any automated deletion.

See https://supabase.com/docs/guides/storage/schema/design and https://supabase.com/docs/guides/storage/security/access-control.
