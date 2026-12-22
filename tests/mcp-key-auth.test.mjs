// MCP key check: header preferred, URL key optional. Run: node --test tests/mcp-key-auth.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { bearerToken, mcpKeyMatches, urlKeysAllowed } from "../lib/mcp-auth.ts";

const KEY = "k".repeat(40);
const req = (query = "", headers = {}) => new Request(`https://crm.example/api/mcp${query}`, { headers });

test("no configured key refuses every request", () => {
  assert.equal(mcpKeyMatches(req("", { authorization: `Bearer ${KEY}` }), {}), false);
  assert.equal(mcpKeyMatches(req(`?key=${KEY}`), { MCP_API_KEY: "" }), false);
});

test("the Bearer header is accepted and checked", () => {
  const env = { MCP_API_KEY: KEY };
  assert.equal(mcpKeyMatches(req("", { authorization: `Bearer ${KEY}` }), env), true);
  assert.equal(mcpKeyMatches(req("", { authorization: `bearer   ${KEY}  ` }), env), true);
  assert.equal(mcpKeyMatches(req("", { authorization: "Bearer wrong" }), env), false);
  assert.equal(mcpKeyMatches(req("", { authorization: KEY }), env), false, "a bare key without Bearer is refused");
});

test("missing or empty keys are refused", () => {
  const env = { MCP_API_KEY: KEY };
  assert.equal(mcpKeyMatches(req(), env), false);
  assert.equal(mcpKeyMatches(req("?key="), env), false);
  assert.equal(mcpKeyMatches(req("", { authorization: "Bearer " }), env), false);
});

test("a URL key still works by default, so existing URL-only connectors keep working", () => {
  assert.equal(urlKeysAllowed({}), true);
  assert.equal(mcpKeyMatches(req(`?key=${KEY}`), { MCP_API_KEY: KEY }), true);
  assert.equal(mcpKeyMatches(req("?key=wrong"), { MCP_API_KEY: KEY }), false);
});

test("MCP_URL_KEY=off refuses keys in the URL but still accepts the header", () => {
  for (const value of ["off", "OFF", " off "]) {
    const env = { MCP_API_KEY: KEY, MCP_URL_KEY: value };
    assert.equal(urlKeysAllowed(env), false);
    assert.equal(mcpKeyMatches(req(`?key=${KEY}`), env), false);
    assert.equal(mcpKeyMatches(req(`?key=${KEY}`, { authorization: `Bearer ${KEY}` }), env), true);
  }
});

test("a correct header wins over a wrong URL key", () => {
  // Before this change a wrong ?key= hid a correct header and the request failed.
  assert.equal(mcpKeyMatches(req("?key=wrong", { authorization: `Bearer ${KEY}` }), { MCP_API_KEY: KEY }), true);
});

test("a key of a different length is refused without comparing raw lengths", () => {
  const env = { MCP_API_KEY: KEY };
  assert.equal(mcpKeyMatches(req("", { authorization: `Bearer ${KEY}x` }), env), false);
  assert.equal(mcpKeyMatches(req("", { authorization: `Bearer ${KEY.slice(1)}` }), env), false);
});

test("bearerToken parses only the Bearer scheme", () => {
  assert.equal(bearerToken("Bearer abc"), "abc");
  assert.equal(bearerToken("Basic abc"), "");
  assert.equal(bearerToken(null), "");
});

test("the MCP route uses the shared key check", () => {
  const route = readFileSync(new URL("../app/api/mcp/route.ts", import.meta.url), "utf8");
  assert.match(route, /if \(!mcpKeyMatches\(req\)\) return new Response\("Unauthorized", \{ status: 401 \}\)/);
  assert.doesNotMatch(route, /searchParams\.get\("key"\)/, "the route must not read the key itself");
});
