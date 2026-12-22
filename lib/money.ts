// Pure billing arithmetic and dates. No imports, so it runs in the browser, on the server and in node --test.
// All sums are done in whole pence.

export type Item = { description: string; qty: number; unit_price: number; vat_rate: number };
export type DiscountType = "none" | "flat" | "percent";
export type Instalment = { label: string; amount: number; due_date: string | null };

export const pence = (n: number | string | null | undefined) => Math.round((Number(n) || 0) * 100);
export const pounds = (p: number) => p / 100;
export const gbp = (n: number | string | null | undefined) =>
  `${Number(n) < 0 ? "-" : ""}£${Math.abs(Number(n) || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function cleanItems(raw: unknown, vatRegistered: boolean): Item[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 100).map((r) => ({
    description: String(r?.description ?? "").trim().slice(0, 500),
    qty: Math.max(0, Math.round((Number(r?.qty) || 0) * 100) / 100),
    unit_price: Math.max(0, pounds(pence(r?.unit_price))),
    vat_rate: vatRegistered ? Math.min(100, Math.max(0, Number(r?.vat_rate) || 0)) : 0,
  })).filter((i) => i.description && i.qty > 0);
}

/**
 * Totals for a document. The discount is shared across lines in proportion, so VAT is charged on the
 * discounted value of each line at that line's rate.
 */
export function totals(items: Item[], discountType: DiscountType, discountValue: number, pricesIncludeVat: boolean) {
  const lines = items.map((i) => Math.round(pence(i.unit_price) * i.qty));
  const subtotal = lines.reduce((a, b) => a + b, 0);
  const wanted = discountType === "percent" ? Math.round(subtotal * Math.min(100, Math.max(0, discountValue)) / 100)
    : discountType === "flat" ? pence(discountValue) : 0;
  const discount = Math.min(subtotal, Math.max(0, wanted));
  let left = discount, vat = 0;
  lines.forEach((line, n) => {
    const share = n === lines.length - 1 ? left : Math.min(left, Math.round(subtotal ? discount * line / subtotal : 0));
    left -= share;
    const net = line - share;
    const rate = items[n].vat_rate;
    vat += Math.round(pricesIncludeVat ? net * rate / (100 + rate) : net * rate / 100);
  });
  const total = subtotal - discount + (pricesIncludeVat ? 0 : vat);
  return { subtotal: pounds(subtotal), discount: pounds(discount), vat: pounds(vat), total: pounds(total), lines: lines.map(pounds) };
}

/**
 * Turns instalment rows (each a percentage or an amount) into amounts that add up to the total.
 * The last row takes any rounding difference. Returns an error message if the rows cannot make the total.
 */
export function buildSchedule(total: number, rows: { label?: string; value: number; unit: "percent" | "amount"; due_date?: string | null }[]): { schedule: Instalment[] } | { error: string } {
  const used = rows.filter((r) => Number(r.value) > 0);
  if (!used.length) return { schedule: [] };
  const t = pence(total);
  const amounts = used.map((r) => (r.unit === "percent" ? Math.round(t * Number(r.value) / 100) : pence(r.value)));
  const diff = t - amounts.reduce((a, b) => a + b, 0);
  if (Math.abs(diff) > used.length) return { error: "The instalments must add up to the invoice total" };
  amounts[amounts.length - 1] += diff;
  if (amounts.some((a) => a <= 0)) return { error: "Each instalment must be more than zero" };
  return { schedule: used.map((r, n) => ({ label: String(r.label || (n === 0 && used.length > 1 ? "Deposit" : `Instalment ${n + 1}`)).slice(0, 80), amount: pounds(amounts[n]), due_date: r.due_date || null })) };
}

type Owing = { amount_gbp: number | string; amount_paid?: number | string | null; due_date?: string | null; schedule?: Instalment[] | null };

export const balanceOf = (inv: Owing) => pounds(Math.max(0, pence(inv.amount_gbp) - pence(inv.amount_paid)));

/** What the client should be asked to pay now: the next unpaid instalment, otherwise the whole balance. */
export function dueNow(inv: Owing): { amount: number; due_date: string | null; label: string | null } {
  const balance = pence(inv.amount_gbp) - pence(inv.amount_paid);
  if (balance <= 0) return { amount: 0, due_date: null, label: null };
  let cumulative = 0;
  for (const s of inv.schedule ?? []) {
    cumulative += pence(s.amount);
    const short = cumulative - pence(inv.amount_paid);
    if (short > 0) return { amount: pounds(Math.min(short, balance)), due_date: s.due_date || inv.due_date || null, label: s.label };
  }
  return { amount: pounds(balance), due_date: inv.due_date ?? null, label: null };
}

export const today = (now = new Date()) => now.toLocaleDateString("en-CA", { timeZone: "Europe/London" });

const utc = (d: string) => new Date(`${d}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => { const x = utc(d); x.setUTCDate(x.getUTCDate() + n); return iso(x); };
export const daysBetween = (from: string, to: string) => Math.round((utc(to).getTime() - utc(from).getTime()) / 86400000);

/** The occurrence after `date`. Monthly and yearly keep the start day, clamped to short months (31 Jan, 28 Feb, 31 Mar). */
export function nextDate(date: string, unit: "day" | "week" | "month" | "year", count: number, startDate: string) {
  if (unit === "day") return addDays(date, count);
  if (unit === "week") return addDays(date, 7 * count);
  const d = utc(date);
  const months = d.getUTCFullYear() * 12 + d.getUTCMonth() + (unit === "year" ? 12 * count : count);
  const y = Math.floor(months / 12), m = months % 12;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(y, m, Math.min(utc(startDate).getUTCDate(), last))));
}

/**
 * The reminder to send today, if any. Offsets are days from the due date (negative is before).
 * When several have been missed only the latest is sent, and the earlier ones are marked done.
 */
export function reminderDue(dueDate: string | null, on: string, offsets: number[], sent: string[]) {
  if (!dueDate) return null;
  const age = daysBetween(dueDate, on);
  const reached = offsets.filter((o) => o <= age).sort((a, b) => a - b);
  if (!reached.length) return null;
  const offset = reached[reached.length - 1];
  if (sent.includes(`${dueDate}:${offset}`)) return null;
  return { offset, mark: reached.map((o) => `${dueDate}:${o}`) };
}

export function lateFee(balance: number, type: "flat" | "percent", value: number) {
  return pounds(type === "percent" ? Math.round(pence(balance) * value / 100) : pence(value));
}

/** The label shown for a document, derived from its stored status. */
export function displayStatus(d: Owing & { kind: string; status: string; response?: string | null; amount_refunded?: number | string | null }, on = today()) {
  if (d.status === "void") return "void";
  if (d.kind === "estimate") return d.response ?? d.status;
  if (d.status === "paid") return "paid";
  if (Number(d.amount_refunded) > 0 && Number(d.amount_paid) <= 0) return "refunded";
  if (d.status === "sent") {
    const due = dueNow(d).due_date;
    if (due && due < on) return "overdue";
    if (Number(d.amount_paid) > 0) return "part paid";
  }
  return d.status;
}
