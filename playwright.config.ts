import { defineConfig, devices } from "@playwright/test";

// This integration intentionally runs only signed-out tests on a local build.
// No preview URLs, provider credentials or signed-in staging tests are used.
const PORT = Number(process.env.E2E_PORT ?? 3100);
const local = `http://127.0.0.1:${PORT}`;
const chromiumPath = process.env.PW_CHROMIUM_PATH;
export default defineConfig({
  testDir: "e2e/public",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"],["html",{open:"never"}]] : "list",
  use: {
    baseURL: local,
    trace: "off",
    screenshot: "only-on-failure",
    ...(chromiumPath ? {launchOptions:{executablePath:chromiumPath}} : {}),
  },
  projects: [
    {name:"desktop",use:{...devices["Desktop Chrome"]}},
    {name:"mobile",use:{...devices["Pixel 7"]}},
  ],
  webServer:{
    command:`npx next start -p ${PORT}`,
    url:`${local}/login`,
    reuseExistingServer:false,
    timeout:120_000,
    env:{
      NEXT_PUBLIC_SUPABASE_URL:"http://127.0.0.1:9",
      NEXT_PUBLIC_SUPABASE_ANON_KEY:"e2e-placeholder-anon-key",
      NEXT_PUBLIC_APP_URL:local,
      CRON_SECRET:"e2e-placeholder-cron-secret",
      TWILIO_AUTH_TOKEN:"",
      STRIPE_WEBHOOK_SECRET:"",
      RESEND_API_KEY:"",
      CALCOM_WEBHOOK_SECRET:"",
      EMAIL_CAMPAIGN_PILOT_MODE:"disabled",
      EMAIL_CAMPAIGN_PILOT_WORKSPACE_ID:"",
    },
  },
});
