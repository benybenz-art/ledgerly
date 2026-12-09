// Search that ignores punctuation, spaces, case and accents, so "1001001",
// "xxxx1001" or "td 2003" all find "XXXX-1001-001" / "TD-XXXX-2003".
export function normalize(s: string | null | undefined): string {
  return (s ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");
}

/** Every word of the query must appear (punctuation-free) somewhere in the fields. */
export function matches(query: string, fields: (string | null | undefined)[]): boolean {
  const words = query.split(/\s+/).map(normalize).filter(Boolean);
  if (!words.length) return true;
  const hay = fields.map(normalize).join("\u0000");
  const joined = fields.map(normalize).join("");
  return words.every((w) => hay.includes(w)) || joined.includes(words.join(""));
}
