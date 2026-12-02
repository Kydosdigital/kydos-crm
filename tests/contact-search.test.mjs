import assert from "node:assert/strict";
import test from "node:test";
import {
  contactPage, contactSearchOrFilter, normaliseContactSearch, normaliseContactTag,
} from "../lib/contact-search.ts";

const COLUMNS = ["first_name", "last_name", "email", "phone", "company"];

for (const field of COLUMNS) {
  test("simple contact search includes " + field, () => {
    assert.ok(contactSearchOrFilter("alex")?.includes(field + '.ilike."%alex%"'));
  });
}

test("empty and whitespace-only queries do not apply a filter", () => {
  assert.equal(contactSearchOrFilter("  \n\t"), null);
  assert.equal(contactSearchOrFilter(undefined), null);
});

test("multiple words search across different columns in one AND expression", () => {
  const filter = contactSearchOrFilter(" QA     Pilot ");
  assert.ok(filter?.startsWith("and(or("));
  assert.ok(filter?.includes('first_name.ilike."%QA%"'));
  assert.ok(filter?.includes('last_name.ilike."%Pilot%"'));
  assert.equal(filter?.match(/\bor\(/g)?.length, 2);
});

test("commas and parentheses stay inside quoted PostgREST filter values", () => {
  const filter = contactSearchOrFilter("Doe, (Ltd)");
  assert.ok(filter?.includes('"%Doe,%"'));
  assert.ok(filter?.includes('"%(Ltd)%"'));
  assert.ok(filter?.startsWith("and(or("));
});

test("quotes and backslashes are escaped in quoted PostgREST filter values", () => {
  const filter = contactSearchOrFilter('a"b\\c');
  assert.ok(filter?.includes('a\\"b\\\\\\\\c'));
});

test("LIKE wildcard characters are literal, not unrestricted searches", () => {
  const filter = contactSearchOrFilter("100%_team");
  assert.ok(filter?.includes("100\\\\%\\\\_team"));
  assert.ok(!filter?.includes('"%100%_team%"'));
});

test("control characters, excess whitespace, length and terms are bounded", () => {
  assert.equal(normaliseContactSearch("  QA\n Pilot \r\t  "), "QA Pilot");
  assert.equal(normaliseContactSearch("a".repeat(1000)).length, 100);
  assert.equal(contactSearchOrFilter("a b c d e f g h")?.match(/\bor\(/g)?.length, 6);
  assert.equal(normaliseContactTag("  test\n tag  "), "test  tag");
  assert.equal(normaliseContactTag("a".repeat(1000)).length, 80);
});

test("invalid pagination values cannot cause infinite or negative ranges", () => {
  for (const value of [undefined, "", "0", "-3", "1.5", "Infinity", "NaN", "abc", "1e300"]) {
    assert.equal(contactPage(value), 1);
  }
  assert.equal(contactPage("2"), 2);
  assert.equal(contactPage("999999"), 10000);
});
