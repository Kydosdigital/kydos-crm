import assert from "node:assert/strict";
import test from "node:test";
import { outlookInboxPages, outlookTextBody } from "../lib/outlook-inbox.ts";

const SINCE = "2026-12-21T00:00:00.000Z";
const UNTIL = "2026-12-22T00:00:00.000Z";
const MESSAGE = { id: "synthetic/id+", bodyPreview: "Short preview" };

test("Outlook inbox follows an opaque continuation without changing the window", async (t) => {
  const next = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$skiptoken=synthetic%2Ftoken";
  const fetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer synthetic");
    assert.equal(options.redirect, "error");
    if (String(url) === next) return Response.json({ value: [{ id: "second" }] });
    assert.equal(url.searchParams.get("$filter"), "receivedDateTime ge " + SINCE + " and receivedDateTime lt " + UNTIL);
    return Response.json({ value: [{ id: "first" }], "@odata.nextLink": next });
  });
  const result = [];
  for await (const batch of outlookInboxPages("synthetic", SINCE, UNTIL, new AbortController().signal)) result.push(...batch);
  assert.deepEqual(result, [{ id: "first" }, { id: "second" }]);
  assert.equal(fetch.mock.callCount(), 2);
});

test("Outlook inbox rejects a continuation outside the Graph origin before sending credentials", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ value: [], "@odata.nextLink": "https://mail.example.test/v1.0/messages" }));
  const pages = outlookInboxPages("synthetic", SINCE, UNTIL, new AbortController().signal);
  assert.deepEqual(await pages.next(), { done: false, value: [] });
  await assert.rejects(pages.next(), /invalid inbox continuation/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("Outlook requests and preserves the full plain-text body", async (t) => {
  const text = "Complete body\n\nSecond paragraph.";
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://graph.microsoft.com/v1.0/me/messages/synthetic%2Fid%2B?$select=body");
    assert.equal(options.headers.Prefer, 'outlook.body-content-type="text"');
    return Response.json({ body: { contentType: "text", content: text } });
  });
  assert.equal(await outlookTextBody(MESSAGE, "synthetic", new AbortController().signal), text);
});

test("Outlook falls back to the preview if Graph returns HTML", async (t) => {
  t.mock.method(globalThis, "fetch", async () => Response.json({
    body: { contentType: "html", content: "<p>Provider did not apply the preference.</p>" },
  }));
  assert.equal(await outlookTextBody(MESSAGE, "synthetic", new AbortController().signal), MESSAGE.bodyPreview);
});
