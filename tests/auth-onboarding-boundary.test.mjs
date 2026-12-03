// Static integration regression for PR #40. Run: node --test tests/auth-onboarding-boundary.test.mjs
// This is a source-level safety gate, not a substitute for authenticated staging UAT.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const signup = read("app/signup/actions.ts");
const onboarding = read("app/onboarding/page.tsx");

test("signup never assigns a workspace or role from registration input", () => {
  assert.match(signup, /supabase\.auth\.signUp\(/);
  assert.match(signup, /data:\s*\{\s*full_name:\s*name\s*\}/);
  assert.doesNotMatch(signup, /(?:from\(["']workspace_members["']\)|create_workspace|role:\s*["'](?:owner|admin|member|client)["'])/);
  assert.match(signup, /new URL\(["']\/auth\/callback\?next=%2Fonboarding["'],\s*base\)/);
});

test("zero-membership onboarding is authenticated and never requires staff privileges", () => {
  assert.match(onboarding, /db\.auth\.getUser\(\)/);
  assert.match(onboarding, /if\s*\(authError\s*\|\|\s*!user\)\s*redirect\(["']\/login["']\)/);
  assert.match(onboarding, /\.from\(["']workspace_members["']\)[\s\S]*?\.eq\(["']user_id["'],\s*user\.id\)/);
  assert.match(onboarding, /if\s*\(!error\s*&&\s*data\?\.length\)\s*redirect\(["']\/contacts["']\)/);
  assert.doesNotMatch(onboarding, /requireStaff\(|requireAdmin\(|create_workspace\(/);
});

test("membership lookup failure never grants CRM navigation", () => {
  assert.match(onboarding, /\{error\s*\?\s*\(/);
  assert.match(onboarding, /couldn&apos;t check your business access/);
});

test("PKCE callback fails closed on malformed or failed exchanges", () => {
  const callback = read("app/auth/callback/route.ts");
  assert.match(callback, /const NEXT = new Set\(\["\/onboarding", "\/contacts"\]\)/);
  assert.match(callback, /NEXT\.has\(next \?\? ""\) \? next! : "\/onboarding"/);
  assert.match(callback, /!code\.trim\(\)/);
  assert.match(callback, /code !== code\.trim\(\)/);
  assert.match(callback, /code\.length > 2048/);
  assert.match(callback, /exchangeCodeForSession\(code\)/);
  assert.match(callback, /if \(error \|\| !data\?\.session \|\| !data\?\.user\)/);
  assert.match(callback, /catch \{[\s\S]*?\/login\?error=verify/);
  assert.doesNotMatch(callback, /console\.(?:log|error|warn)\(/);
});

test("scanner-safe OTP confirmation fails closed and never exposes provider errors", () => {
  const confirm = read("app/auth/confirm/route.ts");
  assert.ok(confirm.includes('method=post action='));
  assert.ok(confirm.includes('typeof token_hash !== "string"'));
  assert.ok(confirm.includes('typeof type !== "string"'));
  assert.ok(confirm.includes('"email", "signup", "invite", "magiclink", "recovery"'));
  assert.ok(confirm.includes('db.auth.verifyOtp({ token_hash, type: type as EmailOtpType })'));
  assert.ok(confirm.includes('if (error || !data?.session || !data?.user) return failed()'));
  assert.ok(confirm.includes('/login?error=verify'));
  assert.ok(!confirm.includes('error.message'));
  assert.ok(!confirm.includes('console.error('));
});

test("workspace creation server action requires existing admin membership", () => {
  const actions = read("app/actions.ts");
  const match = actions.match(/export async function createWorkspace\(fd: FormData\) \{([\s\S]*?)\n\}/);
  assert.ok(match, "createWorkspace action must exist");
  assert.match(match[1], /await requireAdmin\(\)/);
  assert.ok(match[1].indexOf("await requireAdmin()") < match[1].indexOf('db.rpc("create_workspace"'), "authorisation must precede RPC");
});

test("database workspace creation independently enforces an existing admin role", () => {
  const sql = read("supabase/migrations/20261202080858_kd026_create_workspace_admin_guard_live_20261202.sql");
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.create_workspace\(p_name text, p_slug text\)/);
  assert.match(sql, /SECURITY DEFINER/);
  assert.match(sql, /actor := auth\.uid\(\)/);
  assert.match(sql, /actor IS NULL OR NOT EXISTS/);
  assert.match(sql, /wm\.user_id = actor AND wm\.role IN \('owner', 'admin'\)/);
  assert.match(sql, /ERRCODE = '42501'/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.create_workspace\(text, text\) FROM PUBLIC, anon/);
  assert.doesNotMatch(sql, /wm\.role IN \([^)]*'client'/);
});


test("password reset validates server-side length and confirmation before provider update", () => {
  const actions = read("app/actions.ts");
  const match = actions.match(/export async function setPassword\(fd: FormData\) \{([\s\S]*?)\n\}/);
  assert.ok(match, "setPassword action must exist");
  const body = match[1];
  assert.match(body, /password\.length < 10 \|\| password\.length > 128/);
  assert.match(body, /password !== confirmation/);
  assert.ok(body.indexOf("password !== confirmation") < body.indexOf("updateUser({ password })"));
  assert.match(body, /db\.auth\.getUser\(\)/);
  assert.ok(body.indexOf("db.auth.getUser()") < body.indexOf("updateUser({ password })"));
});

test("password reset never exposes provider messages or elevates an unassigned account", () => {
  const actions = read("app/actions.ts");
  const body = actions.match(/export async function setPassword\(fd: FormData\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(body);
  assert.doesNotMatch(body, /error\.message|user_metadata|role:\s*["']owner["']/);
  assert.match(body, /if \(updateFailed\) redirect\("\/set-password\?error=unavailable"\)/);
  assert.match(body, /\.from\("workspace_members"\)/);
  assert.match(body, /\.eq\("user_id", user\.id\)/);
  assert.match(body, /if \(membershipError \|\| !memberships\?\.length\) redirect\("\/onboarding"\)/);
});

test("password reset form confirms password and never renders untrusted error text", () => {
  const form = read("app/set-password/page.tsx");
  assert.match(form, /name="password"[^>]*minLength=\{10\} maxLength=\{128\}/);
  assert.match(form, /name="confirm_password"[^>]*minLength=\{10\} maxLength=\{128\}/);
  assert.match(form, /ERRORS\[error\] \?\? ERRORS\.unavailable/);
  assert.doesNotMatch(form, /<Alert tone="danger">\{error\}<\/Alert>/);
});


test("integration preserves the existing production task actions", () => {
  const actions = read("app/actions.ts");
  const board = read("app/(app)/tasks/actions.ts");
  assert.match(actions, /import \{ taskDueAt \} from "@\/lib\/task-dates"/);
  assert.match(actions, /export async function addTask\(fd: FormData\)/);
  assert.match(actions, /export async function toggleTaskBoard\(fd: FormData\)/);
  assert.match(actions, /export async function assignTask\(fd: FormData\)/);
  assert.match(board, /export async function createBoardTask\(fd: FormData\)/);
});

test("main CI runs Auth, contact, form and task regressions together", () => {
  const workflow = read(".github/workflows/ci.yml");
  assert.match(workflow, /node --test tests\/\*\.test\.mjs/);
});


test("re-inviting a teammate cannot overwrite an existing owner or staff role", () => {
  const actions = read("app/actions.ts");
  const invite = actions.match(/export async function inviteMember\(fd: FormData\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(invite);
  assert.match(invite, /await requireAdmin\(\)/);
  assert.match(invite, /onConflict: "workspace_id,user_id", ignoreDuplicates: true/);
  assert.match(invite, /if \(membershipError\) redirect/);
  assert.doesNotMatch(invite, /invited \$\{email\} as \$\{role\}/);
});


test("unassigned existing accounts can request recovery using a platform sender", () => {
  const mail = read("lib/authmail.ts");
  assert.match(mail, /const existing = await findExistingUser\(email\)/);
  assert.match(mail, /if \(!existing && kind !== "invite"\)/);
  assert.match(mail, /if \(memberships\.length\)/);
  assert.match(mail, /if \(!ws\) \{/);
  assert.match(mail, /\.eq\("slug", "kydos-digital"\)\.maybeSingle\(\)/);
  assert.match(mail, /ws = platform as Workspace/);
  assert.doesNotMatch(mail, /membership_missing/);
  assert.match(mail, /kind === "reset" \? "recovery" : "magiclink"/);
});

test("account recovery never adds team membership or workspace roles", () => {
  const mail = read("lib/authmail.ts");
  assert.doesNotMatch(mail, /\.from\("workspace_members"\)\.(?:insert|upsert|update)/);
  assert.doesNotMatch(mail, /db\.rpc\("create_workspace"/);
  assert.match(mail, /if \(!process\.env\.RESEND_API_KEY \|\| !urlBase\)/);
});


test("public signup is default-closed and can only be explicitly enabled server-side", () => {
  const gate = read("lib/signup-gate.ts");
  assert.match(gate, /process\.env\.KYDOS_SELF_SIGNUP_ENABLED === "true"/);
  assert.doesNotMatch(gate, /NEXT_PUBLIC_/);
  const action = read("app/signup/actions.ts");
  const page = read("app/signup/page.tsx");
  assert.match(action, /import \{ isSelfSignupEnabled \} from "@\/lib\/signup-gate"/);
  assert.match(page, /import \{ isSelfSignupEnabled \} from "@\/lib\/signup-gate"/);
  assert.match(page, /!isSelfSignupEnabled\(\)/);
  const inside = action.match(/export async function createAccount\(form: FormData\) \{([\s\S]*?)\n\}/)?.[1];
  assert.ok(inside);
  const blocked = inside.indexOf('if (!isSelfSignupEnabled()) redirect("/signup?status=closed")');
  const provider = inside.indexOf("supabase.auth.signUp({");
  assert.ok(blocked >= 0 && blocked < provider, "registration gate must run before any Auth signup call");
});
