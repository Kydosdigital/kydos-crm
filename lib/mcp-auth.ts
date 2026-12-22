import { createHash, timingSafeEqual } from "node:crypto";

// Checks the MCP key on an incoming request.
//
// The preferred way to send the key is the "Authorization: Bearer <key>" header.
// The "?key=" query string is still accepted by default because Claude custom
// connectors are configured with a URL only, so the live connection may rely on
// it. A key in a URL ends up in request logs and browser history, so once every
// client sends the header, set MCP_URL_KEY=off to refuse keys in the URL.
//
// Both values are hashed before comparison so the check takes the same time
// whatever was sent and does not reveal the key's length.

type Env = Record<string, string | undefined>;

function digest(value: string) {
  return createHash("sha256").update(value, "utf8").digest();
}

export function urlKeysAllowed(env: Env = process.env) {
  return (env.MCP_URL_KEY ?? "").trim().toLowerCase() !== "off";
}

export function bearerToken(header: string | null) {
  const match = /^Bearer\s+(.+)$/i.exec((header ?? "").trim());
  return match ? match[1].trim() : "";
}

export function mcpKeyMatches(req: Request, env: Env = process.env) {
  const key = env.MCP_API_KEY;
  if (!key) return false;

  const fromHeader = bearerToken(req.headers.get("authorization"));
  const fromUrl = urlKeysAllowed(env) ? new URL(req.url).searchParams.get("key") ?? "" : "";
  const given = fromHeader || fromUrl;
  if (!given) return false;

  return timingSafeEqual(digest(given), digest(key));
}
