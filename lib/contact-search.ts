/**
 * Contact search in Supabase/PostgREST.
 *
 * .or() accepts raw PostgREST logic syntax, so search text must stay inside a
 * quoted filter value. Escape SQL LIKE wildcards as well, so a literal %
 * or _ does not become a wildcard over every workspace contact.
 */
const CONTACT_FIELDS = ["first_name", "last_name", "email", "phone", "company"] as const;

export function normaliseContactSearch(value: string | undefined): string {
  return (value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 100)
    .trim();
}

export function normaliseContactTag(value: string | undefined): string {
  return (value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .slice(0, 80);
}

/** Encode a literal substring for a quoted PostgREST ILIKE pattern. */
function quotedIlikeSubstring(term: string): string {
  const sqlPattern = term.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
  const postgrestPattern = sqlPattern.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return '"%' + postgrestPattern + '%"';
}

/**
 * All words must match, but each word may appear in any of five fields.
 * This supports searches like "QA Pilot" across first and last names.
 * Always combine this with .eq("workspace_id", ws.id) on the query.
 */
export function contactSearchOrFilter(value: string | undefined): string | null {
  const clean = normaliseContactSearch(value);
  if (!clean) return null;
  const words = clean.split(" ").slice(0, 6);
  const acrossFields = (word: string): string =>
    CONTACT_FIELDS.map((field) => field + ".ilike." + quotedIlikeSubstring(word)).join(",");
  if (words.length === 1) return acrossFields(words[0]);
  return "and(" + words.map((word) => "or(" + acrossFields(word) + ")").join(",") + ")";
}

export function contactPage(value: string | undefined): number {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 ? Math.min(number, 10_000) : 1;
}
