// Run: node --test tests/money.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { balanceOf, buildSchedule, cleanItems, displayStatus, dueNow, lateFee, nextDate, reminderDue, totals } from "../lib/money.ts";
import { csvCell } from "../lib/csv-safe.ts";

const item = (unit_price, qty = 1, vat_rate = 20) => ({ description: "x", unit_price, qty, vat_rate });

test("totals add VAT per line after sharing the discount", () => {
  assert.deepEqual(totals([item(100), item(50, 2, 0)], "none", 0, false), { subtotal: 200, discount: 0, vat: 20, total: 220, lines: [100, 100] });
  const d = totals([item(100), item(100, 1, 0)], "percent", 10, false);
  assert.equal(d.discount, 20);
  assert.equal(d.vat, 18);
  assert.equal(d.total, 198);
});

test("VAT inclusive prices keep the total and extract the VAT", () => {
  const t = totals([item(120)], "none", 0, true);
  assert.equal(t.total, 120);
  assert.equal(t.vat, 20);
});

test("pence are exact and a discount never goes below zero", () => {
  assert.equal(totals([item(0.1, 3, 0)], "none", 0, false).total, 0.3);
  assert.equal(totals([item(10, 1, 20)], "flat", 50, false).total, 0);
});

test("unusable lines are dropped and VAT is zero when not registered", () => {
  assert.deepEqual(cleanItems([{ description: " ", qty: 1, unit_price: 5 }, { description: "a", qty: 2, unit_price: "5", vat_rate: 20 }], false), [{ description: "a", qty: 2, unit_price: 5, vat_rate: 0 }]);
});

test("instalments add up exactly, or are refused", () => {
  const r = buildSchedule(100, [{ value: 33.33, unit: "percent" }, { value: 33.33, unit: "percent" }, { value: 33.34, unit: "percent" }]);
  assert.equal(r.schedule.reduce((a, s) => a + Math.round(s.amount * 100), 0), 10000);
  assert.ok("error" in buildSchedule(100, [{ value: 40, unit: "amount" }]));
  assert.deepEqual(buildSchedule(100, []), { schedule: [] });
});

test("the next unpaid instalment is what is due", () => {
  const inv = { amount_gbp: 300, amount_paid: 0, due_date: "2027-03-01", schedule: [{ label: "Deposit", amount: 100, due_date: "2027-01-01" }, { label: "Balance", amount: 200, due_date: "2027-02-01" }] };
  assert.deepEqual(dueNow(inv), { amount: 100, due_date: "2027-01-01", label: "Deposit" });
  assert.deepEqual(dueNow({ ...inv, amount_paid: 130 }), { amount: 170, due_date: "2027-02-01", label: "Balance" });
  // A late fee on top of the schedule is collected after it.
  assert.equal(dueNow({ ...inv, amount_gbp: 320, amount_paid: 300 }).amount, 20);
  assert.equal(balanceOf({ amount_gbp: 300, amount_paid: 310 }), 0);
});

test("monthly dates keep the start day through short months", () => {
  assert.equal(nextDate("2027-01-31", "month", 1, "2027-01-31"), "2027-02-28");
  assert.equal(nextDate("2027-02-28", "month", 1, "2027-01-31"), "2027-03-31");
  assert.equal(nextDate("2027-12-15", "month", 2, "2027-12-15"), "2028-02-15");
  assert.equal(nextDate("2028-02-29", "year", 1, "2028-02-29"), "2029-02-28");
  assert.equal(nextDate("2027-03-27", "week", 2, "2027-03-27"), "2027-04-10");
});

test("only the latest missed reminder is sent, and only once", () => {
  const r = reminderDue("2027-01-01", "2027-01-10", [-3, 0, 7, 14], []);
  assert.equal(r.offset, 7);
  assert.equal(reminderDue("2027-01-01", "2027-01-11", [-3, 0, 7, 14], r.mark), null);
  assert.equal(reminderDue("2027-01-01", "2026-12-20", [-3, 0], []), null);
});

test("late fee and shown status", () => {
  assert.equal(lateFee(199.99, "percent", 5), 10);
  const base = { kind: "invoice", status: "sent", amount_gbp: 100, amount_paid: 0, due_date: "2027-01-01" };
  assert.equal(displayStatus(base, "2027-01-02"), "overdue");
  assert.equal(displayStatus({ ...base, amount_paid: 10 }, "2026-12-30"), "part paid");
});

test("CSV cells cannot become spreadsheet formulas", () => {
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell(-5), '"-5"');
});
