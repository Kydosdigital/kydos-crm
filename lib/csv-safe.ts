/** One CSV cell. A leading =, +, - or @ in text is neutralised so a spreadsheet does not run it as a formula. */
export function csvCell(v: unknown) {
  const s = String(v ?? "");
  const safe = typeof v === "string" && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}
