import { defineConfig, devices } from "@playwright/test";

// End-to-end tests. Two suites:
//  - e2e/public: runs on every PR against a local production build with no backend. It covers the
//    signed-out journey, auth redirects, webhook and API guards, mobile layout and accessibility.
//  - e2e/staging: signed-in journeys. Runs only when E2E_BASE_URL is set, and skips itself unless E2E_EMAIL and
//    E2E_PASSWORD name a dedicated staging test account (see docs/TESTING.md). Never point it at production.
//    With E2E_BASE_URL set, the public suite runs against that deployment as well.
const PORT = Number(process.env.E2E_PORT ?? 3100);
const staging = !!process.env.E2E_BASE_URL;
const chromiumPath = process.env.PW_CHROMIUM_PATH; // optional: a preinstalled Chromium, for sandboxes without `playwright install`

export default defineConfig({
  testDir: "e2e",
  testIgnore: staging ? [] : ["staging/**"],
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? `http://127.0.0.1:${PORT}`,
    trace: "off",
    screenshot: "only-on-failure",
    ...(chromiumPath ? { launchOptions: { executablePath: chromiumPath } } : {}),
    // Vercel preview deployments behind Deployment Protection need the automation bypass secret.
    ...(process.env.VERCEL_AUTOMATION_BYPASS_SECRET
      ? { extraHTTPHeaders: { "x-vercel-protection-bypass": process.env.VERCEL_AUTOMATION_BYPASS_SECRET, "x-vercel-set-bypass-cookie": "true" } }
      : {}),
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: staging ? undefined : {
    command: `npx next start -p ${PORT}`,
    url: `http://127.0.0.1:${PORT}/login`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: {
      // Deliberately unreachable backend: the public suite must pass without Supabase or any provider.
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "e2e-placeholder-anon-key",
      NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${PORT}`,
      CRON_SECRET: "e2e-placeholder-cron-secret",
    },
  },
});
