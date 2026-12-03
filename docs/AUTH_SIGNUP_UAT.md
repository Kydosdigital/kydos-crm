# Account registration, password login and workspace access

## Controlled public-signup rollout (KD-026)
- Production public registration is **OFF by default**. The server-only environment variable `KYDOS_SELF_SIGNUP_ENABLED` must be exactly `true` to enable the signup form **and** the account-creation Server Action; missing, empty or any other value is disabled. This is intentional and fail-closed while Auth email-confirmation and tenant-access checks remain incomplete.
- Never make this a `NEXT_PUBLIC_` variable and never use a client-only flag as a security gate.
- Read-only verified: Resend `social.kydosdigital.com` sending domain is verified and an earlier CRM magic-link email reached the provider's `delivered` state. This does **not** prove Supabase Auth's independent signup-confirmation SMTP service or actual inbox receipt.
- Enable only after reviewing Supabase Auth Email settings, SMTP sender, URL allowlist (`/auth/callback` and `/auth/confirm`), and conducting a synthetic email signup/confirmation/reset/invitation test. Do not use an arbitrary callback origin from request fields. A newly confirmed account must still wait for an authorised workspace invitation.
- Enable the server variable on a controlled test preview first. Only after independent QA, role isolation, verified email receipt and founder release acceptance enable the production variable. Rollback: set it to a non-`true` value or remove it and redeploy/rebuild, confirm both public signup form and direct Server Action submission are blocked. This gate does not disable existing user login or password recovery.
- This feature gate does not replace rate limiting, secure cookies, RLS, provider monitoring, or the already applied database `create_workspace` guard.

## Purpose
Replace the old `/signup` request-access form with real Supabase email/password registration. Existing password login is the default; one-time magic link and password-reset options remain available but secondary.

## Standard new user journey
1. `/signup`: name, email, password and confirmation (10 to 128 characters); server validation plus honeypot.
2. Call `supabase.auth.signUp` on the server using the existing publishable Supabase client, with display-only `full_name` in user metadata. **Never assign a role from registration fields.**
3. With Supabase email confirmations enabled, show the neutral Check your inbox page. Supabase sends the verification email using its **configured SMTP**. Existing-client existence is not exposed by the UI.
4. Verify email via Supabase and either `/auth/callback?code=...` with PKCE exchange, or the existing two-step `/auth/confirm?token_hash=...&type=email` when the signup email template is configured for token hashes.
5. After verification, `/onboarding` checks membership using the signed-in user's Supabase JWT. A member of a workspace goes straight into CRM; an unassigned account sees simple instructions to have an admin add that email under Team > Invite. There is **no self-assigned team/admin role or automatic access to Kydos Digital**.
6. Returning users enter email and password on `/login`. Magic-link and password reset remain in an optional section.
7. Team admin can invite a registered account's email under Team > Invite; membership is scoped to the admin's current workspace.

## Provider setup required before live signups
- In Supabase **Authentication > Providers > Email**, ensure **Allow new users to sign up** and **Confirm email** are enabled in the relevant environment.
- Set **Authentication > URL Configuration** Site URL to the environment's correct application URL. Allow exactly the HTTPS `/auth/callback` redirect(s) for the relevant environment. Production: `https://kydos-crm.vercel.app/auth/callback`. Staging: `https://kydos-crm-staging.vercel.app/auth/callback`. Do not wildcard third-party domains.
- Configure and verify a **custom SMTP sender** in the relevant Supabase Auth project. Supabase's default SMTP is rate-limited and may not deliver to arbitrary team members. Use a verified owned domain. A Resend API key in Vercel **does not automatically configure Supabase Auth SMTP**.
- For cross-device verification and mail-scanner protection, use the **Supabase Confirm signup email template** link to this app's existing two-step `/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/onboarding`. Verify the template in staging first. If using default Supabase `{{ .ConfirmationURL }}` / PKCE instead, test email link redemption in the same browser that registered.
- Secure production signups against spam using Supabase Auth rate limits, CAPTCHA, and email-confirmation policy. Honeypot alone is not sufficient public-abuse protection.

## Release and QA
- [ ] Latest PR GitHub CI, both previews and review approved.
- [ ] Supabase **staging** email confirmations and SMTP configuration verified, no real customer emails.
- [ ] Staging test account receives confirmation email and can sign in with password.
- [ ] Test wrong password, weak password, mismatched password, unknown user, unconfirmed user, duplicate user, scanner-prefetch and expired link.
- [ ] Test password recovery for a verified but unassigned account. It must use only the platform-owned sender, never inherit a client's membership/role. Check rate limiting for repeated password reset requests and availability of the platform sender in each environment.
- [ ] Test user with no membership sees onboarding; user invited as member/client accesses only its workspace; anonymous user sees only public pages; no privilege elevation, user_metadata is never a role.
- [ ] Test team admin invites an already registered user into its current workspace. No automatic privileges from a matching email domain alone.
- [ ] Run browser UAT with actual Supabase Auth identities; do not claim completion from GitHub build alone.

## Database guard deployment dependency (KD-026)
This PR **includes** `supabase/migrations/20261202080858_kd026_create_workspace_admin_guard_live_20261202.sql`. It replaces the privileged `public.create_workspace(text,text)` function and adjusts EXECUTE grants. **Already applied to production on 2 December 2026**, under founder approval, through Supabase `apply_migration` with ledger version `20261202080858` and name `kd026_create_workspace_admin_guard_live_20261202`. This repository file now matches that remote ledger version. Live tests after applying: `anon` EXECUTE denied, QA member creation denied, existing owner creation succeeded inside a rolled-back transaction; final counts remained 2 workspaces, 3 memberships, 2 pipelines and 10 stages. No staging project was touched. **This does not prove signup/SMTP/tenant onboarding UAT or authorise unrestricted signup on its own.**

Historical guard deployment audit and outstanding release checks:
1. COMPLETED on live: captured the existing unguarded function and grants, migration ledger, and workspace/membership counts; verified no relevant table triggers; applied the guard and confirmed the ledger entry.
2. COMPLETED for live guard: reviewed the SQL against the existing function, preserving pipeline/stage creation and existing owner/admin eligibility. If a defect is discovered, use a separately reviewed compensating migration, not ledger edits or an insecure unconditional rollback.
3. COMPLETED on live: applied through Supabase MCP, verified `pg_get_functiondef` role guard, `anon` revocation and `authenticated` checked permissions. Production ledger version `20261202080858`; no lingering test workspace or memberships.
4. PARTIAL: actual authenticated Supabase QA member was denied workspace creation, while an existing owner succeeded in a transaction that was rolled back. Unassigned/client role cases, invalid slug, duplicate slug and complete browser/HTTP checks remain pending. Do not directly insert into `auth.users`; use supported Supabase Auth administration for additional identities.
5. Production database guard is already installed; public signup stays disabled by the server-side gate until confirmation-mail and role UAT passes. A protected merge may deploy gated code without activating public registration, but enabling the production gate requires a separate explicit release check and signed owner acceptance. Keep GHL live until full migration acceptance.

Production Auth configuration and email delivery must be verified separately before public signup.
