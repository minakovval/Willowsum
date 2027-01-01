import type { Money } from "@willowsum/domain-kernel";
import {
  compareSheet,
  FINGERPRINT_FIELDS,
  pairSides,
  planWindow,
  type FingerprintField,
  type KnownSheetRow,
  type KnownTransaction,
  type MergePlan,
  type MergeKind,
  type MergeSide,
  type SheetComparison,
  type SheetRow,
} from "../domain/index.ts";
import { fingerprintRows } from "./fingerprints.ts";
import { isKnownSheetRow, PLAN_EXISTING_MAX, PLAN_PAGE, PlanTooLargeError } from "./plan-import.ts";

/**
 * The server part of the merge with the bank and of the re-import of a table (IMP-04@main-flows FR 3, FR 5–7, IMP-18@main-flows
 * FR 1, FR 2; row G5). Both are read only plans over the account's transactions in the rows' window; the apply (the next
 * part) writes what they say. The transactions come through the transactions module's public `ImportCandidates`.
 */

/** A candidate of the account as `ImportCandidates` gives it (the fields the plans use). */
export type SheetCandidate = KnownTransaction & {
  readonly sheetFingerprint?: string | null;
  readonly statementSource?: boolean;
  readonly manualFields?: readonly string[];
};

export interface SheetPlanDeps {
  readonly importCandidates: {
    page(
      householdId: string,
      query: {
        readonly accountId: string;
        readonly from: string;
        readonly to: string;
        readonly limit: number;
        readonly after?: { readonly date: string; readonly id: string };
      },
    ): Promise<readonly SheetCandidate[]>;
  };
}

async function readAccount(
  deps: SheetPlanDeps,
  householdId: string,
  accountId: string,
  dates: readonly { readonly date: string }[],
): Promise<readonly SheetCandidate[]> {
  const window = planWindow(dates);
  const found: SheetCandidate[] = [];
  if (!window) return found;
  for (let after: { date: string; id: string } | undefined; ;) {
    const page = await deps.importCandidates.page(householdId, {
      accountId,
      ...window,
      limit: PLAN_PAGE,
      ...(after ? { after } : {}),
    });
    found.push(...page);
    if (found.length > PLAN_EXISTING_MAX) throw new PlanTooLargeError();
    const last = page[page.length - 1];
    if (page.length < PLAN_PAGE || !last) break;
    after = { date: last.date, id: last.transactionId };
  }
  return found;
}

export interface IncomingSide {
  /** The row of the file, from 1. */
  readonly row: number;
  readonly date: string;
  /** Signed; for a split row the sum of its parts. */
  readonly amount: Money;
}

const sourcesOf = (t: SheetCandidate): MergeKind[] => {
  if (t.source === "manual") return ["manual"];
  const kinds: MergeKind[] = [];
  if (t.statementSource !== false) kinds.push("statement");
  if (t.sheetFingerprint != null) kinds.push("table");
  return kinds;
};

/**
 * FR 5–7: the rows of a statement file (`kind` «statement») or of a table (`table`) against the account's transactions —
 * a table's and a manual one for a statement row, a statement's and a manual one for a table row. Sides are `row:<n>` for
 * the file's rows. A transaction already merged, hidden, rolled back or merged into another takes no partner.
 */
export async function planBankMerge(
  deps: SheetPlanDeps,
  householdId: string,
  request: {
    readonly accountId: string;
    readonly kind: "statement" | "table";
    readonly rows: readonly IncomingSide[];
  },
): Promise<MergePlan> {
  const existing = (await readAccount(deps, householdId, request.accountId, request.rows)).filter(
    (t) => !t.hidden && !t.merged && t.status === "posted" && t.bankStatus !== "failed",
  );
  const sides: MergeSide[] = [
    ...existing.map((t) => ({
      id: t.transactionId,
      accountId: t.accountId,
      amount: t.amount,
      date: t.date,
      sources: sourcesOf(t),
      transfer: t.transfer,
    })),
    ...request.rows.map((r) => ({
      id: `row:${r.row}`,
      accountId: request.accountId,
      amount: r.amount,
      date: r.date,
      sources: [request.kind] as MergeKind[],
      incoming: true,
    })),
  ];
  // A manual one already matched with a bank row is a merged one: no partner.
  const matched = new Set(existing.filter((t) => t.matched).map((t) => t.transactionId));
  return pairSides(sides.map((s) => (matched.has(s.id) ? { ...s, sources: ["manual", "statement"] } : s)));
}

const FIELD_OF_MANUAL: Readonly<Record<string, FingerprintField>> = {
  date: "date",
  amount: "amount",
  description: "description",
  split: "category",
};

const knownOf = (t: SheetCandidate): KnownSheetRow => ({
  transactionId: t.transactionId,
  accountId: t.accountId,
  fingerprint: t.sheetFingerprint!,
  hasStatement: t.statementSource === true,
  manualFields: (t.manualFields ?? [])
    .map((f) => FIELD_OF_MANUAL[f])
    .filter((f): f is FingerprintField => f !== undefined && FINGERPRINT_FIELDS.includes(f)),
});

/**
 * IMP-04@main-flows FR 3, FR 4, AC4 (scenario 5, #1761 part 2): the rows of a parsed table file for one account, each with
 * the fingerprint the apply writes, against the account's rows imported from a table before — the same known rows the
 * apply's plan (`planImport`) holds them against, in the same window (the rows' dates ± 10 days), so «Перевірка» shows
 * what «Застосувати» does. `known` — how many such rows the window has: 0 — the table was not imported before (no
 * comparison to show). Read only.
 */
export async function compareTableRows(
  deps: SheetPlanDeps,
  householdId: string,
  request: {
    readonly accountId: string;
    readonly rows: readonly {
      readonly row: number;
      readonly date: string;
      readonly sheetFingerprint: string;
      readonly oldSheetFingerprint?: string | undefined;
    }[];
  },
): Promise<SheetComparison & { readonly known: number }> {
  const all = await readAccount(deps, householdId, request.accountId, request.rows);
  const known = all.filter((t) => isKnownSheetRow(t, request.accountId)).map(knownOf);
  const comparison = compareSheet(
    request.rows.map((r) => ({
      row: r.row,
      accountId: request.accountId,
      fingerprint: r.sheetFingerprint,
      oldFingerprint: r.oldSheetFingerprint,
    })),
    known,
  );
  return { ...comparison, known: known.length };
}

/**
 * IMP-04 FR 3, FR 4; IMP-18 FR 1: the new version of a table against the account's rows imported from a table (by
 * fingerprints, never the file's name). The rows' fingerprints come from `fingerprintRows`.
 */
export async function planSheetReimport(
  deps: SheetPlanDeps,
  householdId: string,
  request: { readonly accountId: string; readonly rows: readonly (SheetRow & { readonly row: number })[] },
): Promise<
  SheetComparison & {
    readonly fingerprints: readonly string[];
    readonly fingerprintOfRow: ReadonlyMap<number, string>;
  }
> {
  const ordered = [...request.rows].sort((a, b) => a.row - b.row);
  const fingerprints = fingerprintRows(ordered);
  const all = await readAccount(deps, householdId, request.accountId, ordered);
  const known: KnownSheetRow[] = all
    .filter((t) => t.sheetFingerprint != null && t.accountId === request.accountId && !t.merged)
    .map(knownOf);
  const comparison = compareSheet(
    ordered.map((r, i) => ({ row: r.row, accountId: request.accountId, fingerprint: fingerprints[i]! })),
    known,
  );
  return {
    ...comparison,
    fingerprints,
    fingerprintOfRow: new Map(ordered.map((r, i) => [r.row, fingerprints[i]!])),
  };
}
