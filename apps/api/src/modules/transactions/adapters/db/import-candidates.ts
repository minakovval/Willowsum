import { Money } from "@willowsum/domain-kernel";
import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";

/**
 * What module duplicate-matching reads to plan an import batch (IMP-04@PoC FR 1–6; wave 2 row 43): the transactions of
 * one account dated in [from, to], hidden ones too (a hidden imported one is still in the balance), never a merged
 * manual duplicate (it is the same operation as the one it is merged into — a manual one merged into the bank's row on
 * apply, IMP-04 FR 5, too); dated by the bank's date (`bank_date`, 0027; a transaction without one, at `occurred_on`), so a date the
 * person changed does not hide the row from the key (IMP-04 AC2); a merged imported one is read (`merged`): a replaced pending one (IMP-04 FR 6) is still the
 * key match of the same row in a later statement. A transaction rolled back with its batch (IMP-16 FR 2) is never read. One page in the order of (date, id) after a cursor,
 * on the index `transactions_by_account`. Read only; the rule of duplicate-matching decides.
 */
export interface ImportCandidate {
  readonly transactionId: string;
  readonly accountId: string;
  /** Signed, in the transaction's currency. */
  readonly amount: Money;
  /** The amount the bank printed (`bank_amount`, 0029), whatever the person corrected; absent — `amount`. */
  readonly bankAmount?: Money;
  /** The bank's date of an imported one (`bank_date`, 0027), else the date shown. */
  readonly date: string;
  /** The bank's text of an imported one (kept apart from the user's edits, #637), else the description. */
  readonly description: string | null;
  /** The balance after the operation as the statement printed it; null — none (a manual one). */
  readonly balanceAfter: Money | null;
  readonly status: "posted" | "pending";
  readonly source: "manual" | "imported";
  /** The import batch that created it; null — a manual one. */
  readonly importBatchId: string | null;
  /** The file and its row it was imported from (`import_file_id`, `import_row`); absent — a manual one. */
  readonly importRow?: { readonly fileId: string; readonly row: number };
  readonly hidden: boolean;
  /** A side of a transfer between own accounts. */
  readonly transfer: boolean;
  /** Another transaction is merged into it («ще ні з чим не зіставлена» is false). */
  readonly matched: boolean;
  /** Merged into another transaction (an imported one: a replaced pending one). */
  readonly merged: boolean;
  /** IMP-01 FR 16 (0022_bank_status.sql): the bank's status it was written with; absent — none. */
  readonly bankStatus?: "processing" | "failed";
  /** IMP-18@main-flows FR 1 (0024): the fingerprint of the table row it came from; null — no table source. */
  readonly sheetFingerprint: string | null;
  /** IMP-18@import FR 4: the digest of the bank's operation identifier (0030); absent — none. */
  readonly operationKey?: string;
  /** IMP-04@main-flows FR 6: an imported one with a statement source (a statement row, or a table row merged with one). */
  readonly statementSource: boolean;
  /** Fields changed by hand (`manual_fields`, 0021), as the column names them. */
  readonly manualFields: readonly string[];
  /** IMP-18@main-flows FR 3: when the transaction was recorded (ISO instant), so an apply sees what appeared after the parse. */
  readonly createdAt: string;
}

export interface ImportCandidatesQuery {
  readonly accountId: string;
  readonly from: string;
  readonly to: string;
  readonly limit: number;
  /** The last (date, id) of the previous page. */
  readonly after?: { readonly date: string; readonly id: string };
}

interface Row {
  id: string;
  account_id: string;
  amount: string;
  currency: string;
  occurred_on: string;
  description: string | null;
  balance_after: string | null;
  status: "posted" | "pending";
  source: "manual" | "imported";
  import_batch_id: string | null;
  import_file_id: string | null;
  import_row: number | null;
  hidden: boolean;
  transfer: boolean;
  matched: boolean;
  merged: boolean;
  bank_amount: string | null;
  bank_currency: string | null;
  bank_status: "processing" | "failed" | null;
  sheet_fingerprint: string | null;
  operation_key: string | null;
  statement_source: boolean;
  manual_fields: string[];
  created_at: Date;
}

/** The statement of one page (exported for the test of its plan on the index). */
export const IMPORT_CANDIDATES_SQL = `SELECT t.id, t.account_id, t.amount::text AS amount, t.bank_amount::text AS bank_amount, t.bank_currency, t.currency, COALESCE(t.bank_date, t.occurred_on)::text AS occurred_on,
          -- IMP-05@main-flows FR 9: a text typed by hand over a file's empty one is no bank text.
          CASE WHEN t.source = 'imported' AND 'description' = ANY(t.manual_fields) THEN t.bank_description
               ELSE COALESCE(t.bank_description, t.description) END AS description, t.balance_after::text AS balance_after,
          t.status, t.source, t.import_batch_id, t.import_file_id, t.import_row, t.hidden, t.bank_status, t.sheet_fingerprint, t.manual_fields, t.created_at, t.operation_key,
          (t.source = 'imported' AND (t.sheet_fingerprint IS NULL OR t.bank_reference IS NOT NULL
             OR EXISTS (SELECT 1 FROM transactions twin
                         WHERE twin.household_id = t.household_id AND twin.merged_into = t.id
                           AND twin.sheet_fingerprint = t.sheet_fingerprint))) AS statement_source,
          t.transfer_id IS NOT NULL AS transfer, t.merged_into IS NOT NULL AS merged,
          EXISTS (SELECT 1 FROM transactions m
                   WHERE m.household_id = t.household_id AND m.merged_into = t.id
                     AND NOT (m.superseded_by_bank AND m.bank_status IS NOT DISTINCT FROM 'failed')) AS matched
     FROM transactions t
    WHERE t.household_id = $1 AND t.account_id = $2 AND COALESCE(t.bank_date, t.occurred_on) BETWEEN $3::date AND $4::date
      AND (t.merged_into IS NULL OR t.source = 'imported') AND t.rolled_back_at IS NULL
      AND ($5::date IS NULL OR (COALESCE(t.bank_date, t.occurred_on), t.id) > ($5::date, $6::uuid))
    ORDER BY COALESCE(t.bank_date, t.occurred_on), t.id
    LIMIT $7`;

export const importCandidatesParams = (householdId: string, query: ImportCandidatesQuery): unknown[] => [
  householdId,
  query.accountId,
  query.from,
  query.to,
  query.after?.date ?? null,
  query.after?.id ?? null,
  query.limit,
];

export async function importCandidates(
  q: ModuleQueryRunner,
  householdId: string,
  query: ImportCandidatesQuery,
): Promise<readonly ImportCandidate[]> {
  const { rows } = await q.query<Row>(IMPORT_CANDIDATES_SQL, importCandidatesParams(householdId, query));
  return rows.map((r) => ({
    transactionId: r.id,
    accountId: r.account_id,
    amount: Money.of(r.amount, r.currency),
    ...(r.bank_amount === null || r.bank_currency === null
      ? {}
      : { bankAmount: Money.of(r.bank_amount, r.bank_currency) }),
    date: r.occurred_on,
    description: r.description,
    balanceAfter: r.balance_after === null ? null : Money.of(r.balance_after, r.currency),
    status: r.status,
    source: r.source,
    importBatchId: r.import_batch_id,
    ...(r.import_file_id === null || r.import_row === null
      ? {}
      : { importRow: { fileId: r.import_file_id, row: r.import_row } }),
    hidden: r.hidden,
    transfer: r.transfer,
    matched: r.matched,
    merged: r.merged,
    ...(r.bank_status ? { bankStatus: r.bank_status } : {}),
    sheetFingerprint: r.sheet_fingerprint,
    ...(r.operation_key ? { operationKey: r.operation_key } : {}),
    statementSource: r.statement_source,
    manualFields: r.manual_fields,
    createdAt: r.created_at.toISOString(),
  }));
}
