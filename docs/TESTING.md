# Testing Kydos CRM

This guide covers the automated checks, how they run in GitHub Actions, and how to run the signed-in journey against a staging or preview deployment. Nothing here needs local infrastructure: every suite runs in GitHub Actions.

## The layers

| Layer | Command | What it proves | Needs |
| --- | --- | --- | --- |
| Lint | `npm run lint` | ESLint (Next core web vitals and TypeScript rules) | nothing |
| Types | `npm run typecheck` | `next typegen` route types, then `tsc --noEmit` | nothing |
| Unit and regression | `npm test` (`node --test tests/*.test.mjs`) | Pure library behaviour and source-level guards (auth boundary, workspace scoping, RBAC, CI wiring) | nothing |
| Build | `npm run build` | The production bundle compiles and type-checks | nothing |
| Public end-to-end | `npm run test:e2e` | Real browser against a production build: route protection, login and signup pages, webhook and API guards, security headers, accessibility (axe, WCAG 2.1 AA) and mobile overflow | Chromium (CI installs it) |
| Signed-in end-to-end | `E2E_BASE_URL=... npm run test:e2e` | Sign-in, contacts, notes, tasks, search, core pages, mobile layout and sign-out against a real deployment | A staging test account |

`npm run check` runs lint, types, unit tests and build in one go.

### Unit tests

Node 24 runs the `.mjs` tests directly and strips types when they import `.ts` files, so only dependency-free libraries can be imported (for example `lib/automationSteps.ts`, `lib/emailBrand.ts`, `lib/tracking.ts`, `lib/stripe.ts`, `lib/signup-gate.ts`). For anything that needs Supabase or Next, the tests read the source and assert the guard is present, which is how the existing auth and RBAC regressions work.

### Public end-to-end suite

`playwright.config.ts` starts `next start` on port 3100 against an unreachable Supabase URL (`http://127.0.0.1:9`) with placeholder keys. That is deliberate:

- every protected page must still redirect to `/login`, so a failure to reach the auth backend can never leak a page;
- webhooks must reject unsigned requests before touching the database;
- no real data or credentials are involved.

Projects: `desktop` (Desktop Chrome) and `mobile` (Pixel 7). Specs live in `e2e/public/`.

### Signed-in suite (staging and preview)

`e2e/staging/core-journey.spec.ts` only runs when `E2E_BASE_URL` is set, and skips itself unless `E2E_EMAIL` and `E2E_PASSWORD` are also set. It creates a contact named `e2e-<timestamp>@example.com`, adds a note and a task, finds it by search and, when `E2E_CLEANUP=1`, deletes it again. It never sends messages, never touches billing and never changes settings.

**Never point it at production.** Use a dedicated staging user that belongs to a throwaway staging workspace. Staging currently has no Auth users (see [STAGING_UAT.md](STAGING_UAT.md)); create one through the Supabase dashboard or Auth API, not by SQL into `auth.users`.

## GitHub Actions

### `CI` (`.github/workflows/ci.yml`)

Runs on every push to `main` and every pull request.

1. `check` job: `npm ci`, lint, typecheck, `node --test tests/*.test.mjs`, `next build`. The `.next` output is uploaded as an artefact.
2. `e2e` job (after `check`): downloads that build, installs Chromium and runs the public Playwright suite on desktop and mobile. The HTML report is uploaded as `playwright-report` whether it passes or fails.

Older runs on the same branch are cancelled when a new commit lands.

### `Preview e2e` (`.github/workflows/preview-e2e.yml`)

Runs the signed-in suite against a Vercel preview whenever Vercel reports a successful non-production deployment, or on demand from the Actions tab with a `base_url` input. It needs these repository secrets:

| Secret | Purpose |
| --- | --- |
| `E2E_EMAIL` | Staging test user's email |
| `E2E_PASSWORD` | Staging test user's password |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Lets the browser past Vercel deployment protection (Project settings, Deployment Protection, Protection Bypass for Automation) |

Without the account secrets the workflow still runs and the signed-in tests report as skipped. GitHub only runs `deployment_status` workflows from the default branch, so this starts working once merged.

**Important:** preview deployments must point at the staging Supabase project, not production, before these secrets are added. Check the preview environment variables in Vercel first.

## Running locally (optional)

Nobody has to run anything locally; CI covers it. If you want to:

```bash
npm ci
```

```bash
npm run check
```

```bash
npx playwright install chromium
```

```bash
npm run build && npm run test:e2e
```

## Adding tests

- A bug fix gets a regression test in `tests/` that fails on the old code.
- New public routes get a guard test in `e2e/public/api-guards.spec.ts`.
- New signed-in flows get a step in `e2e/staging/core-journey.spec.ts`. Keep it reversible and clean up after itself.
- Use `expectNoSeriousA11yViolations` and `expectNoHorizontalOverflow` from `e2e/helpers.ts` on any new page.
