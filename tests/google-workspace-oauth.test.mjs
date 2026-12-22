import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import {
  GOOGLE_WORKSPACE_SCOPES,
  decryptGoogleToken,
  encryptGoogleToken,
  googleAuthorization,
  googleWorkspaceConfig,
  grantedGoogleScopes,
} from "../lib/google-workspace-oauth.ts";

test("Google OAuth issues unique state and S256 PKCE with a fixed callback", () => {
  const key = randomBytes(32);
  Object.assign(process.env, {
    GOOGLE_WORKSPACE_CLIENT_ID: "synthetic-client",
    GOOGLE_WORKSPACE_CLIENT_SECRET: "synthetic-secret",
    GOOGLE_WORKSPACE_TOKEN_KEY: key.toString("base64url"),
    NEXT_PUBLIC_APP_URL: "https://crm.example.test",
  });
  const config = googleWorkspaceConfig();
  assert.ok(config);
  assert.equal(config.secure, true);
  const { url, state, verifier } = googleAuthorization(config);
  assert.equal(url.origin, "https://accounts.google.com");
  assert.equal(url.searchParams.get("redirect_uri"), "https://crm.example.test/api/auth/google-workspace/callback");
  assert.equal(url.searchParams.get("state"), state);
  assert.notEqual(state, googleAuthorization(config).state);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("code_challenge"), createHash("sha256").update(verifier).digest("base64url"));
  assert.equal(url.searchParams.get("client_secret"), null);
  process.env.NEXT_PUBLIC_APP_URL = "http://crm.example.test";
  assert.equal(googleWorkspaceConfig(), null);
});

test("any partially granted Google Workspace consent is rejected", () => {
  assert.equal(grantedGoogleScopes(GOOGLE_WORKSPACE_SCOPES.join(" ")), true);
  for (const scope of GOOGLE_WORKSPACE_SCOPES) {
    assert.equal(grantedGoogleScopes(GOOGLE_WORKSPACE_SCOPES.filter((value) => value !== scope).join(" ")), false);
  }
  assert.equal(grantedGoogleScopes(undefined), false);
});

test("encrypted refresh tokens can be read only with the matching workspace context and key", () => {
  const key = randomBytes(32);
  const token = "synthetic-refresh-token";
  const encrypted = encryptGoogleToken(key, "alpha", token);
  assert.notEqual(encrypted, encryptGoogleToken(key, "alpha", token));
  assert.equal(decryptGoogleToken(key, "alpha", encrypted), token);
  assert.throws(() => decryptGoogleToken(key, "beta", encrypted));
  assert.throws(() => decryptGoogleToken(randomBytes(32), "alpha", encrypted));
});
