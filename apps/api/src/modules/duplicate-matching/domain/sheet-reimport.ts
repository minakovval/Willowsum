import {
  parseFingerprint,
  FINGERPRINT_FIELDS,
  type FingerprintField,
  type FingerprintParts,
} from "./sheet-fingerprint.ts";
import { PlanTooLargeError } from "./import-plan.ts";
import { MATCH_WINDOW_DAYS } from "./matching.ts";

/** The most candidate checks one comparison makes; more — refused (`PlanTooLargeError`). */
export const SHEET_WORK_MAX = 2_000_000;

/**
 * The re-import of a table (IMP-04@main-flows FR 3; IMP-18@main-flows FR 1), pure. The new version of a table is
 * compared with the account's rows imported from the table before, by fingerprints (never by file name):
 *
 * - «Без змін» — the fingerprint is among the known ones: skipped, nothing created;
 * - «Змінені» — a row whose fingerprint is not known, with exactly one candidate among the known rows nothing in the new
 *   table claims, of the same account, which differs in exactly one field: date (within ±3 days), amount, description
 *   or category with the split; several candidates, or more than one differing field — «Новий» (and the old one stays
 *   «Зниклий»);
 * - «Нові» — the rest of the rows: added by the usual import rules;
 * - «Зниклі з таблиці» — known rows nothing in the table stands for: the transaction stays; «Лишити» (default) or
 *   «Прибрати» is the person's explicit choice.
 */

export interface KnownSheetRow {
  readonly transactionId: string;
  readonly accountId: string;
  readonly fingerprint: string;
  /** The fields a person changed by hand in Willowsum (`transactions.manual_fields`), in the table's field names. */
  readonly manualFields?: readonly FingerprintField[];
  /** The transaction is merged with a statement row, so its date, amount and description come from the bank. */
  readonly hasStatement?: boolean;
}

export interface NewSheetRow {
  readonly row: number;
  readonly accountId: string;
  readonly fingerprint: string;
  /** The row's fingerprint over the text as the mask of earlier imports stored it; absent — the same. */
  readonly oldFingerprint?: string | undefined;
}

export type SheetRowGroup =
  | { readonly row: number; readonly kind: "unchanged"; readonly of: string }
  | { readonly row: number; readonly kind: "new" }
  | {
      readonly row: number;
      readonly kind: "changed";
      readonly of: string;
      readonly field: FingerprintField;
      /** FR 4: the default of «Взяти». */
      readonly take: "sheet" | "as-is" | "bank";
      /** FR 4: the field was changed by hand — «ваша зміна». */
      readonly yourChange: boolean;
    };

export interface SheetComparison {
  readonly rows: readonly SheetRowGroup[];
  /** Known rows the table no longer has, with the default decision «Лишити». */
  readonly missing: readonly { readonly transactionId: string; readonly decision: "keep" }[];
  /** The pills over the table: «Усі», «Змінені», «Нові», «Зниклі з таблиці», «Без змін» (FR 3). */
  readonly counts: {
    readonly all: number;
    readonly changed: number;
    readonly new: number;
    readonly missing: number;
    readonly unchanged: number;
  };
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/** The one field in which two fingerprints of one account differ; null — none or several (or another occurrence). */
export function singleDifference(a: FingerprintParts, b: FingerprintParts): FingerprintField | null {
  if (a.account !== b.account || a.occurrence !== b.occurrence) return null;
  const differing = FINGERPRINT_FIELDS.filter((f) => a[f] !== b[f]);
  const [only] = differing;
  if (differing.length !== 1 || only === undefined) return null;
  if (only === "date" && Math.abs(dayNumber(a.date) - dayNumber(b.date)) > MATCH_WINDOW_DAYS) return null;
  return only;
}

/** FR 4: manual change first («Як є»), then the bank's value («З банку»), the rest from the table. */
export function defaultTake(
  field: FingerprintField,
  known: Pick<KnownSheetRow, "manualFields" | "hasStatement">,
): { readonly take: "sheet" | "as-is" | "bank"; readonly yourChange: boolean } {
  if (known.manualFields?.includes(field)) return { take: "as-is", yourChange: true };
  if (known.hasStatement && field !== "category") return { take: "bank", yourChange: false };
  return { take: "sheet", yourChange: false };
}

export function compareSheet(
  incoming: readonly NewSheetRow[],
  known: readonly KnownSheetRow[],
): SheetComparison {
  const byFingerprint = new Map<string, KnownSheetRow>();
  for (const k of known) if (!byFingerprint.has(k.fingerprint)) byFingerprint.set(k.fingerprint, k);
  const ordered = [...incoming].sort((a, b) => a.row - b.row);
  const taken = new Set<string>();
  const unchanged = new Map<number, KnownSheetRow>();
  // The earlier mask's fingerprint first: it is the more exact one (it holds the whole text a stored row was made of).
  for (const printOf of [(r: NewSheetRow) => r.oldFingerprint, (r: NewSheetRow) => r.fingerprint])
    for (const r of ordered) {
      const print = unchanged.has(r.row) ? undefined : printOf(r);
      const k = print === undefined ? undefined : byFingerprint.get(print);
      if (k && !taken.has(k.transactionId)) {
        taken.add(k.transactionId);
        unchanged.set(r.row, k);
      }
    }
  const free = known.filter((k) => !taken.has(k.transactionId));
  // The free known rows indexed by every field left out: a row's candidates share all the other parts with it.
  const keyWithout = (p: FingerprintParts, left: FingerprintField) =>
    [p.account, p.occurrence, ...FINGERPRINT_FIELDS.map((f) => (f === left ? "" : p[f]))].join("|");
  const index = new Map<string, { k: KnownSheetRow; parts: FingerprintParts }[]>();
  for (const k of free) {
    const parts = parseFingerprint(k.fingerprint);
    if (!parts) continue;
    for (const f of FINGERPRINT_FIELDS) {
      const key = keyWithout(parts, f);
      const list = index.get(key);
      if (list) list.push({ k, parts });
      else index.set(key, [{ k, parts }]);
    }
  }
  let work = 0;
  // A row's candidates: the free known rows differing in exactly one field. A candidate claimed by two rows is no one's.
  const candidatesOf = new Map<number, { k: KnownSheetRow; field: FingerprintField }[]>();
  const claims = new Map<string, number>();
  for (const r of ordered) {
    if (unchanged.has(r.row)) continue;
    const found: { k: KnownSheetRow; field: FingerprintField }[] = [];
    for (const print of [r.fingerprint, r.oldFingerprint]) {
      const mine = print === undefined ? null : parseFingerprint(print);
      if (!mine) continue;
      for (const f of FINGERPRINT_FIELDS)
        for (const { k, parts } of index.get(keyWithout(mine, f)) ?? []) {
          if (++work > SHEET_WORK_MAX) throw new PlanTooLargeError();
          if (k.accountId !== r.accountId) continue;
          // Found by the row's own fingerprint already: one candidate, not two.
          if (singleDifference(mine, parts) === f && !found.some((x) => x.k === k))
            found.push({ k, field: f });
        }
    }
    candidatesOf.set(r.row, found);
    for (const f of found) claims.set(f.k.transactionId, (claims.get(f.k.transactionId) ?? 0) + 1);
  }
  const rows: SheetRowGroup[] = [];
  for (const r of ordered) {
    const same = unchanged.get(r.row);
    if (same) {
      rows.push({ row: r.row, kind: "unchanged", of: same.transactionId });
      continue;
    }
    const found = candidatesOf.get(r.row) ?? [];
    const only = found.length === 1 ? found[0] : undefined;
    if (only && claims.get(only.k.transactionId) === 1) {
      taken.add(only.k.transactionId);
      rows.push({
        row: r.row,
        kind: "changed",
        of: only.k.transactionId,
        field: only.field,
        ...defaultTake(only.field, only.k),
      });
    } else rows.push({ row: r.row, kind: "new" });
  }
  const missing = known
    .filter((k) => !taken.has(k.transactionId))
    .map((k) => ({ transactionId: k.transactionId, decision: "keep" as const }));
  const count = (kind: SheetRowGroup["kind"]) => rows.filter((r) => r.kind === kind).length;
  return {
    rows,
    missing,
    counts: {
      all: rows.length + missing.length,
      changed: count("changed"),
      new: count("new"),
      missing: missing.length,
      unchanged: count("unchanged"),
    },
  };
}
