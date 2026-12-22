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

## Cleanup draft implementation (not enabled)

The daily cleanup route is CRON_SECRET protected and off unless MEDIA_CLEANUP_MODE=report or apply and MEDIA_CLEANUP_WORKSPACE_ID is explicitly set. Report is read-only. Apply claims up to 10 reservations older than 24 hours with row locking and a 15-minute lease; browser writes cannot set lifecycle fields. Quarantined reservations cannot upload new objects or become attachments. A late valid upload is restored, referenced assets are preserved, unknown metadata is held, and only confirmed mismatches are removed through Storage API. Tombstone metadata is retained intentionally to reconcile late objects. Failed or ambiguous operations retry after lease expiry, and successful completion rechecks database metadata. An expired lease is never treated as authority to delete.

After approval: configure the dedicated synthetic workspace, run report first, verify metrics, then enable apply only for that workspace. Tests must include spoofed reservation age/state, overlapping claims, valid in-flight arrival, mismatch, missing/unknown metadata, protected referenced assets, stale leases, provider errors and retry. No live cleanup enablement is included. Retention/purge of tombstones is a separate decision.

See https://supabase.com/docs/guides/storage/schema/design and https://supabase.com/docs/guides/storage/security/access-control.
