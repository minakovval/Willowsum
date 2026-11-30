/**
 * The merchant of each row of a history file (BUD-21@PoC FR 9). Pure and deterministic: the same cleaned texts always
 * give the same merchants. A row has several text columns (the counterparty, the description, the other text columns
 * the engine recognised in no other role); each is cleaned by module merchants (read only, the caller does it), and
 * the merchant is the first of them, in that order, whose cleaned value is not empty and not a «загальна фраза банку».
 */

/** FR 9: a value is a bank's general phrase when it stands in at least this many rows… */
export const GENERAL_PHRASE_MIN_ROWS = 10;
/** …next to at least this many different cleaned values of another text column. */
export const GENERAL_PHRASE_MIN_VALUES = 5;

/** The cleaned values compare without case and without spaces at the ends. */
const fold = (text: string): string => text.trim().toLowerCase();

/**
 * FR 9: the merchant of each row — `names[i][c]` is the cleaned value of row i's text column c (null — empty or
 * nothing left once cleaned), the columns in the order «контрагент, опис, інші текстові колонки зліва направо». A
 * general phrase of the file is a column's cleaned value that in at least 10 rows stands next to at least 5 different
 * cleaned values of another text column («оплата карткою» next to different recipients); it is never the merchant.
 */
export function rowMerchants(names: readonly (readonly (string | null)[])[]): (string | null)[] {
  const width = names.reduce((w, r) => Math.max(w, r.length), 0);
  const key = (r: readonly (string | null)[], c: number): string | null => {
    const v = r[c];
    if (v === null || v === undefined) return null;
    const k = fold(v);
    return k === "" ? null : k;
  };
  // For each column and value: per other column, the rows they share and that column's distinct values.
  const general: Set<string>[] = Array.from({ length: width }, () => new Set<string>());
  if (width > 1) {
    const seen: Map<string, { rows: number[]; values: Set<string>[] }>[] = Array.from(
      { length: width },
      () => new Map(),
    );
    for (const r of names)
      for (let c = 0; c < width; c++) {
        const v = key(r, c);
        if (v === null) continue;
        let entry = seen[c]!.get(v);
        if (!entry) {
          entry = {
            rows: Array.from({ length: width }, () => 0),
            values: Array.from({ length: width }, () => new Set<string>()),
          };
          seen[c]!.set(v, entry);
        }
        for (let d = 0; d < width; d++) {
          if (d === c) continue;
          const other = key(r, d);
          if (other === null) continue;
          entry.rows[d]! += 1;
          // A value beside it that contains it («Сільпо» next to «Сільпо Київ вул. …») is the same name, not another.
          if (!other.includes(v)) entry.values[d]!.add(other);
        }
      }
    for (let c = 0; c < width; c++)
      for (const [v, entry] of seen[c]!)
        if (
          entry.rows.some(
            (n, d) => n >= GENERAL_PHRASE_MIN_ROWS && entry.values[d]!.size >= GENERAL_PHRASE_MIN_VALUES,
          )
        )
          general[c]!.add(v);
  }
  return names.map((r) => {
    for (let c = 0; c < r.length; c++) {
      const v = key(r, c);
      if (v !== null && !general[c]!.has(v)) return r[c]!.trim();
    }
    return null;
  });
}
