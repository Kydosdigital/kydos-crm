import { test, expect } from "@playwright/test";

// Every machine-facing endpoint must refuse unsigned or unauthenticated requests.
// These run against a build with no provider secrets, so they also prove the guards fail closed when misconfigured.

test("cron runner refuses requests without the shared secret", async ({ request }) => {
  expect((await request.get("/api/cron/automations")).status()).toBe(401);
  expect((await request.get("/api/cron/automations", { headers: { authorization: "Bearer wrong" } })).status()).toBe(401);
});

test("email campaign pilot refuses unauthorised requests", async ({request}) => {
  expect((await request.get("/api/cron/email-campaign-pilot")).status()).toBe(401);
  expect((await request.get("/api/cron/email-campaign-pilot",{headers:{authorization:"Bearer wrong"}})).status()).toBe(401);
});

for (const path of ["/api/cron/media-cleanup","/api/cron/meta-maintenance","/api/cron/meta-publish"]) {
  test(`${path} refuses missing or invalid bearer`, async ({request}) => {
    expect((await request.get(path)).status()).toBe(401);
    expect((await request.get(path,{headers:{authorization:"Bearer wrong"}})).status()).toBe(401);
  });
}

const SIGNED_WEBHOOKS = ["/api/webhooks/stripe", "/api/webhooks/resend", "/api/webhooks/calcom", "/api/webhooks/meta"];
for (const path of SIGNED_WEBHOOKS) {
  test(`${path} rejects an unsigned delivery`, async ({ request }) => {
    const res = await request.post(path, { data: { type: "forged" } });
    expect(res.status()).toBe(403);
  });
}

for (const path of ["/api/webhooks/twilio", "/api/webhooks/twilio-voice"]) {
  test(`${path} never accepts an unsigned delivery`, async ({ request }) => {
    const res = await request.post(path, { form: { From: "+447700900123", Body: "forged" } });
    expect(res.status()).toBe(403);
  });
}

test("inbound lead API requires its bearer key", async ({ request }) => {
  expect((await request.post("/api/inbound", { data: { email: "x@example.com" } })).status()).toBe(401);
});

test("MCP endpoint requires its key", async ({ request }) => {
  expect((await request.post("/api/mcp", { data: { jsonrpc: "2.0", id: 1, method: "tools/list" } })).status()).toBe(401);
});

test("contact export requires a signed-in user", async ({ request }) => {
  expect((await request.get("/api/contacts/export")).status()).toBe(401);
});

test("tracking redirect refuses unsigned links (no open redirect)", async ({ request }) => {
  const res = await request.get("/api/t/c?m=00000000-0000-0000-0000-000000000000&u=https://evil.example&s=bad", { maxRedirects: 0 });
  expect(res.status()).toBe(404);
});

test("unsubscribe link with a bad token changes nothing and says so", async ({ page }) => {
  await page.goto("/u/00000000-0000-0000-0000-000000000000?t=forged");
  await expect(page.getByText("This link is not valid")).toBeVisible();
});

test("internal pages cannot be framed by other sites; hosted forms can", async ({ request }) => {
  const login = await request.get("/login");
  expect(login.headers()["x-frame-options"]).toBe("SAMEORIGIN");
  expect(login.headers()["x-content-type-options"]).toBe("nosniff");
  const form = await request.get("/f/form/example", { failOnStatusCode: false });
  expect(form.headers()["x-frame-options"]).toBeUndefined();
});

test("confirmed marketing links are public but forged actions cannot be viewed or submitted", async ({request})=>{
 const path="/a/00000000-0000-0000-0000-000000000001/00000000-0000-0000-0000-000000000002/forged";
 const view=await request.get(path,{maxRedirects:0});
 expect(view.status()).toBe(404);expect(await view.text()).toContain("This link is unavailable");
 expect(view.headers()["cache-control"]).toContain("no-store");
 expect((await request.post(path,{form:{confirm:"yes"},maxRedirects:0})).status()).toBe(404);
});
