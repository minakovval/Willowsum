import type { Money } from "@willowsum/domain-kernel";
import { normalizeDescription } from "./import-plan.ts";

/**
 * The fingerprint of a table row (IMP-18@main-flows FR 1, FR 2; IMP-04@main-flows FR 3), pure. A row of the user's own
 * table is told by: account, date, amount, currency, description, category and split as the table writes them, and the
 * occurrence number among identical rows of the table (two coffees of a day are two rows, FR 2). It is kept apart from
 * the bank's values and the person's changes and never changes with a merge.
 *
 * The form is `s1:<account>:<date>:<amount>:<description>:<category>:<n>`: each text field is the first 10 hex
 * characters of its SHA-256 (never the text itself), the date is the day written as YYYYMMDD, `n` is the occurrence from
 * 1. It fits `transactions.sheet_fingerprint` (`[A-Za-z0-9:_-]{8,200}`). Because every field has its own part, a re-import
 * can tell which single field of a row changed (IMP-04 FR 3 «Змінені») without the old text.
 */

export const FINGERPRINT_VERSION = "s1";
export const FINGERPRINT_FIELDS = ["date", "amount", "description", "category"] as const;
export type FingerprintField = (typeof FINGERPRINT_FIELDS)[number];

export interface SheetPart {
  readonly category: string | null;
  /** Signed, in the row's currency. */
  readonly amount: Money;
}

/** A row of the table as the parse gives it (the values the table writes, not the bank's). */
export interface SheetRow {
  readonly accountId: string;
  /** YYYY-MM-DD. */
  readonly date: string;
  /** Signed total; for a split row the sum of its parts. */
  readonly amount: Money;
  readonly description: string | null;
  readonly category: string | null;
  /** The split as written; absent or empty — none. */
  readonly parts?: readonly SheetPart[];
}

/**
 * The digest the fingerprint is built with: lower-case hex SHA-256 of the UTF-8 text. The domain has no cryptography
 * and no I/O (ARC-01 FR 5; NFR-15 FR 24); the application layer passes `node:crypto`'s digest in.
 */
export type Sha256Hex = (text: string) => string;

const categoryText = (row: Pick<SheetRow, "category" | "parts">) =>
  JSON.stringify([
    (row.category ?? "").normalize("NFKC").trim().toLowerCase(),
    (row.parts ?? []).map((p) => [
      (p.category ?? "").normalize("NFKC").trim().toLowerCase(),
      `${p.amount.currency} ${p.amount.amount.toString()}`,
    ]),
  ]);

/** The fingerprint of the row's `occurrence`-th appearance (from 1) among identical rows. */
export function sheetFingerprint(row: SheetRow, occurrence: number, sha256Hex: Sha256Hex): string {
  const hash = (text: string) => sha256Hex(text).slice(0, 10);
  if (!Number.isInteger(occurrence) || occurrence < 1) throw new RangeError("occurrence starts at 1");
  return [
    FINGERPRINT_VERSION,
    hash(row.accountId),
    row.date.replaceAll("-", ""),
    hash(`${row.amount.currency} ${row.amount.amount.toString()}`),
    hash(normalizeDescription(row.description)),
    hash(categoryText(row)),
    String(occurrence),
  ].join(":");
}

/** The fingerprints of a table's rows in the order given: identical rows get 1, 2, … in that order (FR 2). */
export function fingerprintRows(rows: readonly SheetRow[], sha256Hex: Sha256Hex): readonly string[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const base = sheetFingerprint(row, 1, sha256Hex).split(":").slice(0, -1).join(":");
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}:${n}`;
  });
}

/**
 * IMP-04@main-flows FR 3: the fingerprint `fingerprint` would be for the same row in `accountId` (only the account part
 * changes) — a re-import of a table looks up which of the space's accounts its rows went to last time. Null — not a
 * fingerprint of this version.
 */
export function fingerprintForAccount(
  fingerprint: string,
  accountId: string,
  sha256Hex: Sha256Hex,
): string | null {
  if (parseFingerprint(fingerprint) === null) return null;
  const parts = fingerprint.split(":");
  parts[1] = sha256Hex(accountId).slice(0, 10);
  return parts.join(":");
}

export interface FingerprintParts {
  readonly account: string;
  readonly date: string;
  readonly amount: string;
  readonly description: string;
  readonly category: string;
  readonly occurrence: number;
}

/** A fingerprint taken apart; null — not one of this version. */
export function parseFingerprint(fingerprint: string): FingerprintParts | null {
  const m = /^s1:([0-9a-f]{10}):(\d{8}):([0-9a-f]{10}):([0-9a-f]{10}):([0-9a-f]{10}):([1-9]\d{0,8})$/.exec(
    fingerprint,
  );
  if (!m) return null;
  return {
    account: m[1]!,
    date: `${m[2]!.slice(0, 4)}-${m[2]!.slice(4, 6)}-${m[2]!.slice(6)}`,
    amount: m[3]!,
    description: m[4]!,
    category: m[5]!,
    occurrence: Number(m[6]),
  };
}
