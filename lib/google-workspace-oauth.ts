import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export const GOOGLE_WORKSPACE_ENV = [
  "GOOGLE_WORKSPACE_CLIENT_ID",
  "GOOGLE_WORKSPACE_CLIENT_SECRET",
  "GOOGLE_WORKSPACE_TOKEN_KEY",
  "NEXT_PUBLIC_APP_URL",
];

export const GOOGLE_WORKSPACE_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/calendar.freebusy",
];

export function googleWorkspaceConfig() {
  const clientId = process.env.GOOGLE_WORKSPACE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_WORKSPACE_CLIENT_SECRET;
  const secret = process.env.GOOGLE_WORKSPACE_TOKEN_KEY;
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (!clientId || !clientSecret || !secret || !/^[A-Za-z0-9_-]{43}$/.test(secret) || !appUrl) return null;
  try {
    const url = new URL(appUrl);
    const secure = url.protocol === "https:";
    const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((!secure && !local) || url.username || url.password) return null;
    return {
      clientId, clientSecret, key: Buffer.from(secret, "base64url"), secure,
      origin: url.origin,
      redirectUri: new URL("/api/auth/google-workspace/callback", url.origin).href,
      cookieName: secure ? "__Host-kydos-google-workspace" : "kydos-google-workspace",
    };
  } catch {
    return null;
  }
}

type GoogleConfig = NonNullable<ReturnType<typeof googleWorkspaceConfig>>;

export const GOOGLE_SHEETS_SCOPES = ["https://www.googleapis.com/auth/drive.file"];

export function googleAuthorization(config: GoogleConfig, scopes: string[] = GOOGLE_WORKSPACE_SCOPES) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: scopes.join(" "),
    access_type: "offline",
    prompt: "select_account consent",
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  return { url, state, verifier };
}

export function grantedGoogleScopes(scope: string | undefined) {
  const granted = new Set(scope?.split(/\s+/));
  return GOOGLE_WORKSPACE_SCOPES.every((value) => granted.has(value));
}

export class GoogleApiError extends Error {
  readonly status: number;

  constructor(status: number) {
    super("Google Workspace request failed");
    this.status = status;
  }
}

export async function requestGoogle<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    ...init, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new GoogleApiError(response.status);
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

export function googleToken(config: GoogleConfig, grant: Record<string, string>) {
  return requestGoogle<{ access_token?: string; refresh_token?: string; scope?: string }>(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      body: new URLSearchParams({
        ...grant, client_id: config.clientId, client_secret: config.clientSecret,
      }),
    },
  );
}

export function encryptGoogleToken(key: Buffer, workspaceId: string, token: string) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(workspaceId));
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [nonce, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

export function decryptGoogleToken(key: Buffer, workspaceId: string, stored: string) {
  const [nonce, tag, encrypted] = stored.split(".").map((part) => Buffer.from(part, "base64url"));
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAAD(Buffer.from(workspaceId));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
}
