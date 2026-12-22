// The main branch ruleset requires a GitHub Actions status check called "check".
// A job reports under its `name:` when it has one, otherwise under its job id, so
// renaming the job (or giving it a display name) leaves the required check pending
// forever and blocks every pull request. Run: node --test tests/ci-required-checks.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");

function jobBlock(id) {
  const lines = workflow.split("\n");
  const start = lines.findIndex((l) => l === `  ${id}:`);
  if (start === -1) return null;
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (/^  \S/.test(line) || /^\S/.test(line)) break;
    body.push(line);
  }
  return body.join("\n");
}

test("the CI job that main requires still reports as \"check\"", () => {
  const check = jobBlock("check");
  assert.ok(check, "ci.yml must keep a job with the id `check`");
  const name = check.match(/^    name:\s*(.+)$/m)?.[1]?.trim().replace(/^["']|["']$/g, "");
  assert.ok(name === undefined || name === "check", `the check job reports as "${name}", not "check"`);
});

test("the check job runs on pull requests", () => {
  assert.match(workflow, /^\s*pull_request:/m);
});
