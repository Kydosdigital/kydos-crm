# Engineering checklist: CRM quality assurance

Audit of `main` at `dbd28f4` (21 December 2026), with the fixes raised from it. This is an engineering view of the code, not product acceptance: nothing here is marked Done unless a test proves it. The master acceptance record stays in the Build Checklist spreadsheet linked from [WORKSPLIT.md](WORKSPLIT.md).

## Key

- **Implemented**: the code exists on `main` and is wired into the UI or an API route.
- **Automated**: a test in CI covers it (unit `tests/`, or Playwright `e2e/`).
- **Runtime verified**: I exercised it against a running build. "Public build" means the production build with an unreachable Supabase backend, which is enough for guards, redirects and public pages. Anything that needs a signed-in user says **Not run** and needs the staging suite.
- **Broken**: a defect found in this audit. The fix column names the PR.
- **Missing**: not built.

## Baseline on `main`

| Check | Result |
| --- | --- |
| `npm run lint` | 0 errors, 7 warnings |
| `tsc --noEmit` | pass |
| `node --test tests/*.test.mjs` | 64 pass, 0 fail |
| `next build` | exit 0 |
| End-to-end tests | none existed |
| CI | lint, types, unit tests and build; no browser tests |

After this PR: 76 unit tests pass and 70 Playwright tests pass (35 on desktop, 35 on mobile).

## Platform, CI and testing

| Item | Implemented | Automated | Runtime verified | Notes |
| --- | --- | --- | --- | --- |
| Lint, types, unit tests, build in CI | Yes | Yes | Yes | Existing. Kept, with the literal `node --test tests/*.test.mjs` step that a regression test checks for. The job must keep reporting as `check`, because the main ruleset requires that name; `tests/ci-required-checks.test.mjs` guards it |
| Browser end-to-end in CI | **Added** | Yes | 70 pass | New `e2e` job reuses the `check` build artefact |
| Signed-in journey against previews | **Added** | Skips without secrets | **Not run** | Needs a staging Auth user and three repository secrets ([TESTING.md](TESTING.md)) |
| Accessibility checks (axe, WCAG 2.1 AA) | **Added** | Yes, on `/login` and `/signup` | Yes | Serious or critical violations fail the build |
| Mobile overflow checks | **Added** | Yes, public pages; staging spec covers signed-in pages | Yes for public pages | |
| Pinned Playwright and axe versions | **Added** | n/a | n/a | An npm override keeps axe on the same `playwright-core` to avoid type clashes |

## Authentication and accounts

| Item | Implemented | Automated | Runtime verified | Notes |
| --- | --- | --- | --- | --- |
| Protected routes redirect to `/login` when signed out | Yes (`proxy.ts`) | **Added**: 13 routes, desktop and mobile | Yes (public build) | Fails closed when Supabase is unreachable |
| Login page: labels, errors, reset disclosure | Yes | **Added** | Yes | An `error` query string containing script is not rendered as HTML |
| Wrong password shows an error | Yes | **Added** (staging) | **Not run** | |
| Self-registration closed unless `KYDOS_SELF_SIGNUP_ENABLED=true` | Yes | Existing unit test, plus **added** e2e and an exact-string unit test | Yes | Only the exact string `true` opens it |
| Email verification and confirm links (`/auth/confirm`, `/auth/callback`) | Yes | Existing source-level guards | **Not run** | Needs a mail-capable staging inbox ([AUTH_EMAIL_DELIVERY_QA.md](AUTH_EMAIL_DELIVERY_QA.md)) |
| Password reset and `/set-password` | Yes | Existing source guards; **added** redirect check | **Not run** | |
| MFA (aal2 enforcement in `proxy.ts`, `/auth/mfa`) | Yes | None | **Not run** | |
| Sign out | Yes | **Added** (staging) | **Not run** | |

## Workspaces, team and roles

| Item | Implemented | Automated | Runtime verified | Notes |
| --- | --- | --- | --- | --- |
| Workspace switching (`ws` cookie) | Yes | None | **Not run** | Reviewed: an unknown or foreign id falls back to one of the user's own workspaces (`lib/workspace.ts`), so the cookie cannot select another tenant |
| Team invitations | Yes | Existing source guards (role-safe re-invite) | **Not run** | Re-inviting never changes an existing role. Good |
| Remove member | Yes | #52 gate | **Not run** | Ignored database errors, so a failed removal looked successful. **Fixed in #52** |
| Roles: owner, admin, member, client | Yes | Existing RBAC source tests | **Not run** | `requireStaff` and `requireAdmin` guard server actions. `currentRole` fails closed to `client` |
| Client role sees only permitted pages | Partly | Existing | **Not run** | Navigation hiding is UI-only; data protection relies on RLS (0026) and the server-side guards. Direct URL access needs staging UAT |

## Workspace isolation and RLS

| Item | Status | Evidence |
| --- | --- | --- |
| RLS enabled on every table | **Pass** | All 31 tables created in `supabase/migrations` enable RLS. Policies are generated per table in 0025 and 0026 (`is_member` read, `is_staff` write, `is_admin` for configuration) |
| `mail_connections` | Intentional | RLS on with no policies, so it is service-role only. It holds OAuth tokens |
| Server actions scope writes to the active workspace | **Broken, fixed in #51** | 29 `update` and `delete` calls in `app/actions.ts` filtered by record id only. RLS still limited them to workspaces the user belongs to, but a user in two workspaces could change a record in workspace B while working in A, and the service-role calls in `mergeContact` and `importContacts` had no tenant boundary at all. #51 adds the workspace filter everywhere, plus a test that fails if any new unscoped write appears |
| `enrolList` service-role write across tenants | **Broken, fix already open in #16** | Not duplicated in #51. #16 should be prioritised |
| Pages that read a record by id | **Pass**, tightened in #51 | The contact page returns 404 unless the contact is in the active workspace, and the inbox only opens a thread from this workspace's list, so their related reads were already guarded. #51 adds explicit workspace filters as defence in depth, with a test |
| Automation run queries | Open in #26 | Not duplicated |
| Negative cross-tenant UAT (Beta ids from an Alpha session) | **Not run** | [STAGING_UAT.md](STAGING_UAT.md) P0 matrix items 4 to 6 need the six staging users |

## Public endpoints and webhooks

| Endpoint | Expected | Automated | Runtime result |
| --- | --- | --- | --- |
| `/api/cron/*` without or with a wrong bearer | 401 | **Added** | 401 |
| Stripe, Resend, Cal.com and Meta webhooks, unsigned | 403 | **Added** | 403 |
| Twilio Voice TwiML with `&` in the workspace name | Valid XML | **Added** in #69 | **Broken, fixed in #69.** The name and numbers were inserted unescaped, so "Smith & Co" made invalid XML and callers heard an application error (confirmed with an XML parser) |
| Twilio and Twilio Voice webhooks, unsigned | Reject | **Added** (asserts 400 or above) | **500 when `TWILIO_AUTH_TOKEN` is unset.** Fails closed but should return 403. **Fixed in #55** |
| `/api/inbound`, `/api/mcp` without a key | 401 | **Added** | 401 |
| `/api/contacts/export` signed out | 401 | **Added** | 401 |
| `/api/t/c` click tracking, bad signature | 404 | **Added** | 404 |
| `/u/<contact>` unsubscribe, bad token | "This link is not valid" | **Added** | Pass |
| Security headers | `X-Frame-Options: SAMEORIGIN` and `nosniff` on app pages; public forms embeddable | **Added** | Pass |
| MCP key in the query string | Header preferred; URL keys can be turned off | **Added** in #66 (9 tests) | Keys in URLs end up in logs. #66 checks the Bearer header first and adds `MCP_URL_KEY=off`. URL keys stay on by default because Claude custom connectors are set up with a URL only; verified on a production build: header 200, URL key 200 by default and 401 with the switch on, wrong or missing key 401 |
| Stripe signature verification | Accept any matching `v1` | **Added** unit tests | Pass for tamper, replay (301s), wrong secret, missing and garbage headers. Only the last `v1` value was checked, which can reject valid events during secret rotation. **Fixed in #55** |

## CRM modules

| Module | Implemented | Automated | Runtime verified | Findings |
| --- | --- | --- | --- | --- |
| Contacts: create, search, notes, tasks, delete | Yes | Existing search tests; **added** staging journey | **Not run** | |
| Contact import | Yes | None | **Not run** | Rows that failed to save were silently dropped. **Fixed in #52** (reports a failed count) |
| Contact merge | Yes | Scoping test (#51) | **Not run** | Service-role writes were not tenant scoped. **Fixed in #51** |
| Pipelines and opportunities | Yes | Scoping test (#51) | **Not run** | `moveOpportunity` could move a deal onto a stage in another workspace or pipeline. **Fixed in #51** |
| Conversations (inbox, SMS, email, WhatsApp, Outlook, Messenger, Instagram) | Yes | **Added** in #52 | **Not run** | Failed or blocked sends (opted out, no sender configured, provider error) still showed "Saved". **Fixed in #52**; the inbox now shows the reason and stays on the conversation |
| Tasks | Yes | Existing task tests | **Not run** | |
| Automations | Yes | **Added** step and preset parsing tests | **Not run** | `wait: 0` and unparseable waits become 24 hours. Pinned in a test, not changed. Step-insert errors were ignored: **fixed in #52**. Overlapping work in #24, #26 and #33 |
| Templates, snippets, knowledge base | Yes | #52 | **Not run** | Save errors were ignored. **Fixed in #52** |
| Comms agent drafts | Yes | #52 | **Not run** | Approving a draft whose send failed showed success. **Fixed in #52** |
| Invoices, retainers, proposals | Yes | #52 | **Not run** | Status moved to "sent" even when the email failed. **Fixed in #52** (status changes only after a successful send) |
| Email branding | Yes | **Added** | n/a | Plain-text buttons rendered as "Book : url". **Fixed in this PR**. HTML is escaped and `javascript:` URLs are rejected |
| Tracking and unsubscribe | Yes | **Added** | Bad token: pass | Saving preferences when the database fails showed success. **Fixed in #52** |
| Settings | Yes | #52 | **Not run** | Save errors were ignored. **Fixed in #52** |
| Reports, calendar, content calendar, forms, lists, call tracking, WhatsApp templates, usage, integrations | Yes | Existing form tests; none for the rest | **Not run** | Several open PRs change these (see below) |
| Deletes, toggles and other writes across modules | Yes | **Added** in #52 (gate fails on any silent write) | Failure path verified on a production build | 48 writes in 46 actions ignored errors and showed "Saved". **Fixed in #52**: they now fail with an error toast and a new app error boundary. `mergeContact` no longer deletes the duplicate if moving its history fails |

## Mobile and accessibility

| Item | Status | Evidence |
| --- | --- | --- |
| App shell on phones | **Broken, fixed in #53** | The 248px sidebar was always shown, leaving about 164px on a 412px phone. #53 adds an off-canvas drawer below 768px with screenshots and Playwright checks |
| Sidebar label contrast | **Broken, fixed in #53** | 4.36:1, below WCAG AA 4.5:1. Now 6.7:1 |
| Login and signup accessibility | Pass | axe: no serious or critical violations. No horizontal overflow on Pixel 7 |
| Skip link | Pass | Present in the app layout |
| Pages with wide tables on phones | **Not verified** | Needs the signed-in staging suite on a mobile project |

## Placeholder buttons and integrations

| Item | Status | Evidence |
| --- | --- | --- |
| Placeholder buttons and dead links | Pass | Every handler-less `<button>` submits a form with a server action or uses `formAction`; forms without `action` are GET searches; no `href="#"`, "coming soon", hard-coded disabled buttons or empty `onClick` |
| Unconfigured email, SMS, WhatsApp, Messenger and Instagram | Pass | Sends are recorded as failed with a reason; #52 shows it in the UI |
| Stripe without a key | Pass | Invoice is created with the note "Created without a payment link: add STRIPE_SECRET_KEY" |
| AI agent without a key | Pass | The agent page is gated on `ANTHROPIC_API_KEY` |
| Click-to-call without Twilio keys | **Broken, fixed in #69** | Showed "Error: username is required"; now says what to set. Also escapes its TwiML and refuses non-E.164 contact numbers |
| Integrations page: Outlook status | **Broken, fixed in #69** | Showed connected without `MICROSOFT_TENANT_ID` (sign-in URL becomes `/undefined/`) or `CRON_SECRET` (token encryption). Both now required |
| Integrations page: coverage | **Missing, added in #69** | Inbound leads API (`INBOUND_API_KEY`) and scheduled jobs (`CRON_SECRET`) were not listed |
| Scheduled work frequency | **Needs an owner decision** | `vercel.json` runs `/api/cron/automations` once a day at 07:00 UTC, and that job runs automation waits, scheduled messages, date triggers, Outlook inbox sync and the agent sweep. Unless something outside the repo calls it more often, a 2-hour wait can take a day. Options: a paid Vercel plan with frequent crons, or a free external scheduler calling the endpoint with `CRON_SECRET` |

## Open pull requests: duplication and conflicts

Read-only review of the 26 open PRs at the time of the audit. None were modified.

| Concern | PRs | Recommendation |
| --- | --- | --- |
| Duplicate read-only MCP inbox endpoints | #47 and #49 (#16 also edits `app/api/mcp/route.ts`) | Pick one before merging either |
| Task board work duplicated | #9 duplicates the merged KD-127 task board (#42); #9 and #14 both change `app/(app)/tasks/page.tsx` | Close or rebase #9; rebase #14 |
| Two onboarding implementations | #13 (client-onboarding) and #18 (onboarding, stacked on the KD-151 branch) | Decide on one route and model |
| Reports page | #7 and #10 both change `app/(app)/reports/page.tsx` | Merge in sequence |
| `lib/automation.ts` | #16, #24, #26 and #33 | Merge #33 (atomic claims) first, then rebase the others |
| `app/actions.ts` | #16, #36, #51 and #52 | #52 wraps about 50 write statements, so whichever of these lands later needs a rebase. The conflicts are mechanical |
| `components/shell/nav.ts` | #11, #13 and #37 | Trivial conflicts |
| `.github/workflows/ci.yml` | #13 and this PR | #13 adds a test step; keep both |
| Migration numbering | #23 uses 0028 to 0034, #35 uses 0035 to 0037, #33 uses 0038 | No clashes today. Main has 0001 to 0027 and one timestamped migration |
| Stacked chains | #4 then #17, #8 then #19, #35 then #37, #51 then #52 | Merge parents first |
| Merge state | #9, #10, #13, #14 and #18 have conflicts; most others are behind `main` | |
| Paid services | #38 (Pipedream Connect) | Needs owner approval for any paid plan |
| Not touched | #50 and `feat/social-studio-media-foundation` | Out of scope |
| Integration branches (added after the audit) | #62 folds #53, #54 and #55 into a branch stacked on #61; #63 is the combined release candidate | #66 and #69 test-merge cleanly with #62, #63, #58, #61, #47 and #16 |

## Still to do

1. Create a staging test user and add the three preview secrets so the signed-in suite runs on every preview ([TESTING.md](TESTING.md)).
2. Run the staging P0 role matrix ([STAGING_UAT.md](STAGING_UAT.md)) for auth, invitations, workspace switching and cross-tenant negatives.
3. Check pages with wide tables on phones once #53 is in.
4. After #66 is deployed, move each MCP client to the `Authorization: Bearer` header, then set `MCP_URL_KEY=off`.
5. Decide how often scheduled work should run (see "Scheduled work frequency").
