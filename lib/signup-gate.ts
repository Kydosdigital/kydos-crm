/**
 * Controlled rollout of public self-registration.
 * Server-side only. Default OFF on missing or incorrectly configured values.
 * Email confirmation and team onboarding must pass real UAT before enabling.
 */
export function isSelfSignupEnabled(): boolean {
  return process.env.KYDOS_SELF_SIGNUP_ENABLED === "true";
}
