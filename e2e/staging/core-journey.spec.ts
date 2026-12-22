import { test, expect, type Page } from "@playwright/test";
import { expectNoHorizontalOverflow } from "../helpers";

// Signed-in journey against a STAGING deployment with a dedicated test account.
// Required: E2E_BASE_URL, E2E_EMAIL, E2E_PASSWORD. The account must be staff (owner/admin/member) in a staging workspace.
// It creates contacts with an e2e- prefix and @example.com addresses (never deliverable) and sends no messages.
// Set E2E_CLEANUP=1 with an admin account to delete what it created.

const email = process.env.E2E_EMAIL ?? "";
const password = process.env.E2E_PASSWORD ?? "";
test.skip(!email || !password, "E2E_EMAIL and E2E_PASSWORD are not set");
test.describe.configure({ mode: "serial" });

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/(contacts|onboarding)/);
  expect(page.url(), "the test account has no workspace: give it staff access in staging").toContain("/contacts");
}

test("wrong password is refused with a plain message", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password").fill("definitely-not-the-password");
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/error=invalid/);
});

test("create, find, annotate and clean up a contact", async ({ page }) => {
  await signIn(page);
  const stamp = Date.now();
  const first = `e2e-${stamp}`;
  await page.getByRole("button", { name: "Add contact" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill(first);
  await dialog.getByLabel("Last name").fill("Tester");
  await dialog.getByLabel("Email").fill(`${first}@example.com`);
  await dialog.getByLabel("Tags").fill("e2e");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(page).toHaveURL(/\/contacts\/[0-9a-f-]{36}/);
  const contactUrl = page.url();

  await page.getByLabel("Note").fill("Created by the automated staging journey");
  await page.getByRole("button", { name: "Save note" }).click();
  await expect(page.getByText("Created by the automated staging journey")).toBeVisible();

  await page.getByLabel("New task").fill("e2e follow-up");
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(page.getByText("e2e follow-up")).toBeVisible();

  await page.goto(`/contacts?q=${first}`);
  await expect(page.getByRole("link", { name: new RegExp(first) })).toBeVisible();

  if (process.env.E2E_CLEANUP === "1") {
    await page.goto(contactUrl);
    page.on("dialog", (d) => d.accept());
    await page.getByRole("button", { name: /delete/i }).first().click();
    await page.getByRole("button", { name: /delete/i }).last().click().catch(() => {});
    await expect(page).toHaveURL(/\/contacts(\?|$)/);
  }
});

for (const path of ["/contacts", "/pipeline", "/inbox", "/tasks", "/automations", "/reports"]) {
  test(`${path} loads without an error page`, async ({ page }) => {
    await signIn(page);
    const res = await page.goto(path);
    expect(res?.status()).toBeLessThan(400);
    await expect(page.locator("main h1").first()).toBeVisible();
    await expect(page.getByText(/application error|something went wrong/i)).toHaveCount(0);
  });
}

test("signed-in pages fit a phone screen", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile", "mobile project only");
  await signIn(page);
  for (const path of ["/contacts", "/pipeline", "/tasks"]) {
    await page.goto(path);
    await expectNoHorizontalOverflow(page);
  }
});

test("signing out ends the session", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
  await page.goto("/contacts");
  await expect(page).toHaveURL(/\/login/);
});
