import { test, expect } from "@playwright/test";
import { expectNoHorizontalOverflow, expectNoSeriousA11yViolations } from "../helpers";

// Signed-out journey against a production build with no backend.

const PROTECTED = ["/", "/contacts", "/contacts/import", "/pipeline", "/inbox", "/tasks", "/automations", "/settings", "/team", "/reports", "/invoices", "/onboarding", "/set-password"];

for (const path of PROTECTED) {
  test(`signed-out visitor to ${path} is sent to sign in`, async ({ page }) => {
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
  });
}

test("sign-in page has labelled email and password fields and a submit button", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: "Welcome back" })).toBeVisible();
  await expect(page.getByLabel("Email", { exact: true })).toHaveAttribute("type", "email");
  await expect(page.getByLabel("Password")).toHaveAttribute("type", "password");
  await expect(page.getByRole("button", { name: /sign in/i })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create account" })).toHaveAttribute("href", "/signup");
});

test("sign-in errors are shown in plain English, never raw provider text", async ({ page }) => {
  await page.goto("/login?error=invalid");
  await expect(page.getByText("We couldn't sign you in. Check your email and password.")).toBeVisible();
  await page.goto("/login?error=verify");
  await expect(page.getByText(/verify your email address/)).toBeVisible();
  await page.goto("/login?error=" + encodeURIComponent("<script>alert(1)</script>"));
  await expect(page.getByText("We couldn't sign you in. Please try again.")).toBeVisible();
  await expect(page.locator("text=<script>")).toHaveCount(0);
});

test("email-link and password-reset form is reachable from sign in", async ({ page }) => {
  await page.goto("/login");
  await page.getByText("Use an email link or reset your password").click();
  await expect(page.getByLabel("Work email")).toBeVisible();
  await expect(page.getByRole("button", { name: "Email me a sign-in link" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reset password" })).toBeVisible();
});

test("sign-in form refuses to submit without an email", async ({ page }) => {
  await page.goto("/login");
  await page.getByRole("button", { name: /sign in/i }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.getByLabel("Email", { exact: true }).evaluate((el: HTMLInputElement) => el.validity.valueMissing)).toBe(true);
});

test("self-registration stays closed unless explicitly enabled", async ({ page }) => {
  // KYDOS_SELF_SIGNUP_ENABLED is unset in this build, so the gate must fail closed.
  await page.goto("/signup");
  await expect(page.getByRole("heading", { name: "Team registration is being prepared" })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: /go to sign in/i })).toHaveAttribute("href", "/login");
});

for (const path of ["/login", "/signup"]) {
  test(`${path} has no serious accessibility violations`, async ({ page }) => {
    await page.goto(path);
    await expectNoSeriousA11yViolations(page);
  });

  test(`${path} fits the viewport without sideways scrolling`, async ({ page }) => {
    await page.goto(path);
    await expectNoHorizontalOverflow(page);
  });
}
