/**
 * Academic years are typed in different ways across the product and by colleges:
 * "2026-2027", "2026-27", "2026 - 27", "2026/27", "AY 2026-27". These all mean the same year.
 * canonicalAcademicYear() turns any of them into "2026-2027" so they can be compared safely.
 * Text that does not look like a year range is returned trimmed and lower-cased, unchanged otherwise.
 */
export function canonicalAcademicYear(val?: string | null): string {
  const raw = String(val ?? '')
    .replace(/[\u2012-\u2015\u2212]/g, '-')
    .trim();
  if (!raw) return '';
  const m = raw.match(/(\d{4})\s*[-/\u2013 ]\s*(\d{2,4})/);
  if (m) {
    const start = Number(m[1]);
    let end = m[2].length === 2 ? Number(`${String(start).slice(0, 2)}${m[2]}`) : Number(m[2]);
    // "2099-00" style roll-over
    if (m[2].length === 2 && end < start) end += 100;
    return `${start}-${end}`;
  }
  const single = raw.match(/^\D*(\d{4})\D*$/);
  if (single) return `${single[1]}-${Number(single[1]) + 1}`;
  return raw.toLowerCase();
}

/** True when two academic-year labels refer to the same year ("2026-27" === "2026-2027"). */
export function sameAcademicYear(a?: string | null, b?: string | null): boolean {
  const ca = canonicalAcademicYear(a);
  return !!ca && ca === canonicalAcademicYear(b);
}
