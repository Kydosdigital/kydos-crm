import assert from "node:assert/strict";
import test from "node:test";
import { taskDueAt, taskDueGroup } from "../lib/task-dates.ts";

test("London due dates persist as UTC in winter and summer", () => {
  assert.equal(taskDueAt(""), null);
  assert.equal(taskDueAt("2026-12-02T09:30"), "2026-12-02T09:30:00.000Z");
  assert.equal(taskDueAt("2026-07-02T09:30"), "2026-07-02T08:30:00.000Z");
});

test("calendar validation rejects rollover and malformed values", () => {
  for (const value of ["2026-02-29T12:00", "2026-04-31T12:00", "2026-13-01T12:00", "2026-12-01T24:00", "2026-12-01", "2026-12-01T12:00Z"]) {
    assert.throws(() => taskDueAt(value), /valid due date/);
  }
  assert.equal(taskDueAt("2028-02-29T12:00"), "2028-02-29T12:00:00.000Z");
});

test("spring clock change rejects nonexistent times and converts surrounding hours", () => {
  assert.equal(taskDueAt("2026-03-29T00:30"), "2026-03-29T00:30:00.000Z");
  assert.throws(() => taskDueAt("2026-03-29T01:30"), /does not exist/);
  assert.equal(taskDueAt("2026-03-29T02:30"), "2026-03-29T01:30:00.000Z");
});

test("autumn clock change rejects ambiguous times and converts surrounding hours", () => {
  assert.equal(taskDueAt("2026-10-25T00:30"), "2026-10-24T23:30:00.000Z");
  assert.throws(() => taskDueAt("2026-10-25T01:30"), /occurs twice/);
  assert.equal(taskDueAt("2026-10-25T02:30"), "2026-10-25T02:30:00.000Z");
});

test("board groups use London midnight even on a server in another timezone", () => {
  const now = Date.parse("2026-07-02T21:30Z");
  assert.equal(taskDueGroup("2026-07-02T22:30Z", now), "Today");
  assert.equal(taskDueGroup("2026-07-02T23:00Z", now), "This week");
  assert.equal(taskDueGroup("2026-07-02T20:30Z", now), "Overdue");
  assert.equal(taskDueGroup("2026-07-10T12:00Z", now), "Later or no date");
  assert.equal(taskDueGroup(null, now), "Later or no date");
});
