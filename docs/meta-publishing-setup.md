# Meta publishing connection, draft rollout guide

This is deliberately separate from the legacy Messenger / Instagram inbox integration, which uses a global token. Do not reuse that app or its token. The first release is connection-only for one dedicated workspace. No posting endpoint or worker is enabled.

## Configure only after release acceptance

- Create a Meta Business app and configure Facebook Login for Business for user access tokens, selecting only the permissions needed: pages_show_list, pages_read_engagement, pages_manage_posts; instagram_basic and instagram_content_publish for linked professional Instagram accounts. Confirm requirements in the Meta dashboard. An Instagram-only login is a distinct integration and is not implemented.
- Valid OAuth redirect URI: `https://kydos-crm.vercel.app/api/social/meta/callback` (use exact configured NEXT_PUBLIC_APP_URL origin, no wildcard).
- App settings: contact email, business verification if requested, privacy notice and data-deletion/deauthorization routes. Do not submit for App Review until actual publishing is implemented, legal copy approved and signed callback tests pass.
- Environment variables, all server-only except NEXT_PUBLIC_APP_URL: META_PUBLISHING_ENABLED (default off), META_PUBLISHING_APP_ID, META_PUBLISHING_APP_SECRET, META_PUBLISHING_CONFIG_ID, META_PUBLISHING_TOKEN_KEY (32 random bytes encoded as base64; store securely and never in chat), META_PUBLISHING_WORKSPACE_ID (one synthetic test workspace), optional META_PUBLISHING_GRAPH_VERSION (defaults to v27.0; verify selected app API version).
- Never use real customer Meta accounts for initial tests. Select the appropriate test Page and Instagram professional account. Approval/review may be required for external customers.

## Security and acceptance

- Start requires owner/admin membership, active configured workspace and matching request Origin. Random state is stored hashed, bound to the user/workspace, cookie-protected, then atomically consumed.
- Code exchange and candidate discovery happen server-side against fixed Meta hosts. Short-lived user token becomes a long-lived token; only eligible Page tokens are retained. Import is opt-in, not every accessible Page; account selection is atomic and rechecks membership.
- Tokens are AES-256-GCM sealed with workspace/platform/ID associated data, stored in service-role-only tables. Do not rotate the key without re-encrypting existing rows.
- No provider secrets, tokens or raw errors may reach browser markup, logs, URLs or response payloads exposed to users. Meta API requests may require provider credentials in the HTTPS token exchange.
- Verify wrong/expired/replayed state, missing cookie, active workspace switch, non-admin, cancelled consent, missing scopes, Page with no content task, pagination, invalid selected ID, another actor/session, duplicate account across workspaces, valid connect/disconnect, encryption tamper, and fail-closed behavior when config is absent.
- Recheck provider permissions / task and token expiry before any publishing. Never blindly retry an ambiguous publish response.
- A daily secret-protected maintenance route prunes expired connection sessions in the configured workspace. Signed deletion and deauthorization callbacks are implemented but unverified against real Meta requests. They remain callable with the connection flag disabled, and remove only dedicated publishing integration credentials and provider identifiers; user-authored CRM posts remain. Legal review, provider callback tests, publishing integration, and real API tests are additional release gates. Keep META_PUBLISHING_ENABLED off until completed.

References: https://developers.facebook.com/docs/facebook-business-extension/fbe/get-started/business-login, https://developers.facebook.com/docs/graph-api/guides/versioning, https://developers.facebook.com/docs/graph-api/reference/page/feed/, https://developers.facebook.com/docs/resp-plat-initiatives/app-review/introduction/.

## Callback URLs (register only after deployment and verification)

- Data deletion callback: `https://kydos-crm.vercel.app/api/social/meta/data-deletion`
- Deauthorize callback: `https://kydos-crm.vercel.app/api/social/meta/deauthorize`
- Data deletion confirmation: `https://kydos-crm.vercel.app/f/social-data-deletion?code=<opaque-code>`

Signed callbacks must validate HMAC-SHA256, claims, replay, request age and app-scoped user ID. Receipts expose only a random confirmation code, no account identity. Older signed callbacks cannot remove credentials refreshed after the signed event. The integration must have its own Meta app, separate from the legacy inbox, because these callbacks do not delete data held by legacy integrations. Review retention and exact deletion semantics with the owner before registration.

- Draft integration privacy notice for owner review: `https://kydos-crm.vercel.app/f/social-privacy`. It is not a comprehensive CRM privacy policy. Confirm legal basis, retention, processor arrangements, rights, contact details and actual deletion behavior before presenting it to Meta or customers.

## Publication pilot (stacked execution PR)

A second independent execution flag META_PUBLISHING_EXECUTION_ENABLED defaults off. It gates both the admin queue route and secret-protected /api/cron/meta-publish endpoint. Enable only after the account connection and callbacks have passed real provider tests and release approval. Pilot supports approved Facebook text or one JPEG/PNG and Instagram posts with one JPEG. Multi-image, video, Reels, Stories, external media links and additional providers are not accepted; no silent truncation. Captions are limited to 2200 characters initially.

- Choose destination accounts explicitly on an approved post, then queue at its scheduled date or now. Post and attachments are immutable once a dispatch exists; use a new approved post if an operator must make a correction. Queued destinations can be cancelled; running or ambiguous outcomes require provider reconciliation.
- Job claim is atomic and scoped; at most one job per worker invocation. Facebook public write timeout/error is marked unknown, never requeued. Instagram container creation is persisted before public publish; in-progress containers may poll again, max six attempts. Actual publishing is confirmed only by a provider post ID. Parent post becomes Published only when all destinations succeeded.
- For the scheduled pilot, use an approved five-minute pg_cron + pg_net job with the existing CRM cron secret in Vault. Do not add a paid plan or silently create the schedule. Configure the separate /api/cron/meta-publish URL on the exact production host after acceptance. Five-minute polling means approximate, not exact, publishing time. There is no scheduler enabled in this branch.
- Test scheduled claim, concurrency, multi-destination success, partial failure, cancelled/disconnected account, token expiry, network timeout after public write, stale claim, container polling and Meta response missing ID. Test the provider-side post ID using a dedicated test Page and professional Instagram account; no customer publishing until approved.

The provider endpoints are described in https://developers.facebook.com/docs/graph-api/reference/page/feed/ and the Instagram content publishing documentation. Verify exact permissions, formats and API version with actual Meta test assets before release.
