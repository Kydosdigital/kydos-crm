export type LeadRow = {
  row_number: number;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  company: string | null;
};

export const MAX_SHEET_LEADS = 500;

const headerAliases = {
  first: ["first name", "firstname"],
  last: ["last name", "lastname", "surname"],
  name: ["name", "contact name", "full name"],
  email: ["email", "email address", "e-mail"],
  phone: ["phone", "phone number", "mobile"],
  company: ["company name", "company", "business name"],
};

export function sheetLeads(values: string[][], normalizePhone: (value: string) => string | null) {
  if (values.length > MAX_SHEET_LEADS + 1) {
    throw new Error("Use a worksheet with at most 500 lead rows.");
  }
  const headers = (values[0] ?? []).map((value) => String(value ?? "").trim().toLowerCase().replaceAll("_", " "));
  const col = (field: keyof typeof headerAliases) => headers.findIndex((value) => headerAliases[field].includes(value));
  const columns = { first: col("first"), last: col("last"), name: col("name"), email: col("email"), phone: col("phone"), company: col("company") };
  if (columns.email < 0 && columns.phone < 0) throw new Error("The first row needs an Email or Phone column.");

  const seenEmails = new Set<string>();
  const seenPhones = new Set<string>();
  const rows: LeadRow[] = [];
  const invalid: number[] = [];
  const duplicates: number[] = [];

  for (const [index, cells] of values.slice(1).entries()) {
    if (!cells.some((value) => String(value ?? "").trim())) continue;
    const rowNumber = index + 2;
    const read = (i: number) => String(cells[i] ?? "").trim();
    const rawEmail = read(columns.email).toLowerCase();
    const rawPhone = read(columns.phone);
    const email = rawEmail && rawEmail.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : null;
    const normalized = rawPhone && /^[\d+().\s-]+$/.test(rawPhone) ? normalizePhone(rawPhone) : null;
    const phone = normalized && /^\+[1-9]\d{6,14}$/.test(normalized) ? normalized : null;
    if ((!email && !phone) || (rawEmail && !email) || (rawPhone && !phone)) {
      invalid.push(rowNumber);
      continue;
    }
    if ((email && seenEmails.has(email)) || (phone && seenPhones.has(phone))) {
      duplicates.push(rowNumber);
      continue;
    }
    if (email) seenEmails.add(email);
    if (phone) seenPhones.add(phone);
    let first = read(columns.first);
    let last = read(columns.last);
    if (!first && !last) {
      const parts = read(columns.name).split(/\s+/);
      first = parts.shift() ?? "";
      last = parts.join(" ");
    }
    rows.push({ row_number: rowNumber, first_name: first.slice(0, 120) || null, last_name: last.slice(0, 120) || null,
      email, phone, company: read(columns.company).slice(0, 200) || null });
  }
  return { rows, invalid, duplicates };
}
