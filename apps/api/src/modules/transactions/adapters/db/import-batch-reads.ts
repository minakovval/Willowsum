import type { ModuleQueryRunner } from "../../../../platform/db/module-db.ts";
import { transactionCreated } from "../../events.ts";

/**
 * The step «Результат» of the import wizard (IMP-08@PoC FR 11, AC7) for module import-sessions: the transactions an
 * applied batch wrote that a category is asked of — shown (not hidden, so not merged into another), not split (the
 * parts carry the categories) and no side of a transfer (its category is «Переказ»), as they are now. Module
 * categorization says which of them have a category. One page in the order of the batch's rows (file, row) after a
 * cursor, on the unique index `transactions_import_row` (household, batch, file, row). Read only; ids only.
 */
export interface ImportBatchTransaction {
  readonly transactionId: string;
  readonly fileId: string;
  readonly row: number;
}

export interface ImportBatchTransactionsQuery {
  readonly batchId: string;
  readonly limit: number;
  /** The last (file, row) of the previous page. */
  readonly after?: { readonly fileId: string; readonly row: number };
}

/** The statement of one page (exported for the test of its plan on the index). */
export const IMPORT_BATCH_TRANSACTIONS_SQL = `SELECT t.id, t.import_file_id, t.import_row
     FROM transactions t
    WHERE t.household_id = $1 AND t.import_batch_id = $2 AND t.import_file_id IS NOT NULL
      AND NOT t.hidden AND t.rolled_back_at IS NULL AND t.split_mode IS NULL AND t.transfer_id IS NULL
      AND ($3::uuid IS NULL OR (t.import_file_id, t.import_row) > ($3::uuid, $4::int))
    ORDER BY t.import_file_id, t.import_row
    LIMIT $5`;

export const importBatchTransactionsParams = (
  householdId: string,
  query: ImportBatchTransactionsQuery,
): unknown[] => [
  householdId,
  query.batchId,
  query.after?.fileId ?? null,
  query.after?.row ?? null,
  query.limit,
];

/**
 * IMP-08@main-flows FR 14: which of `ids` still have their «Нова транзакція» in the outbox, not handed to its consumers
 * yet (categorization's job for it does not exist until then). On the partial index of pending events; ids only.
 */
export async function createdUndispatched(
  q: ModuleQueryRunner,
  householdId: string,
  ids: readonly string[],
): Promise<ReadonlySet<string>> {
  const { rows } = await q.query<{ id: string }>(
    `SELECT payload->>'transactionId' AS id FROM outbox_events
      WHERE household_id = $1 AND dispatched_at IS NULL AND event_name = $2
        AND payload->>'transactionId' = ANY($3::text[])`,
    [householdId, transactionCreated.name, ids],
  );
  return new Set(rows.map((r) => r.id));
}

export async function importBatchTransactions(
  q: ModuleQueryRunner,
  householdId: string,
  query: ImportBatchTransactionsQuery,
): Promise<readonly ImportBatchTransaction[]> {
  const { rows } = await q.query<{ id: string; import_file_id: string; import_row: number }>(
    IMPORT_BATCH_TRANSACTIONS_SQL,
    importBatchTransactionsParams(householdId, query),
  );
  return rows.map((r) => ({ transactionId: r.id, fileId: r.import_file_id, row: r.import_row }));
}

/**
 * IMP-08@main-flows FR 14 («Готово», the tile «Транзакцій записано»): every transaction the batch wrote that is in the
 * space now — not rolled back, not hidden (merged into another), a deleted one is gone from the table; a transfer side
 * and a split one are among them. Every imported row names its file: said here too, so that the partial index
 * `transactions_import_row` (household, batch, …) serves the read.
 */
const WRITTEN = `FROM transactions t
    WHERE t.household_id = $1 AND t.import_batch_id = $2 AND t.import_file_id IS NOT NULL
      AND t.rolled_back_at IS NULL AND NOT t.hidden`;

/** A transfer side's category is «Переказ» and a split one's are its parts': only a plain one has its own. */
const KIND = `CASE WHEN t.transfer_id IS NOT NULL THEN 'transfer'
                 WHEN t.split_mode IS NOT NULL THEN 'split' ELSE 'plain' END AS kind`;

export interface ImportedWritten {
  readonly transactionId: string;
  readonly accountId: string;
  readonly date: string;
  readonly kind: "plain" | "transfer" | "split";
}

export interface ImportedListed extends ImportedWritten {
  /** The description, or else the counterparty, or else the bank's description. */
  readonly description: string | null;
  readonly amount: { readonly amount: string; readonly currency: string };
}

export interface ImportedNewestQuery {
  readonly batchId: string;
  readonly limit: number;
  /** The last (date, id) of the previous page. */
  readonly after?: { readonly date: string; readonly id: string };
}

/** The statement of all of them (exported for the test of its plan on the index). */
export const IMPORT_WRITTEN_SQL = `SELECT t.id, t.account_id, t.occurred_on::text AS date, ${KIND} ${WRITTEN}`;

/** All of them, ids, accounts, dates and kinds only: the total, the period and the counts per account and category. */
export async function importWritten(
  q: ModuleQueryRunner,
  householdId: string,
  batchId: string,
): Promise<readonly ImportedWritten[]> {
  const { rows } = await q.query<{
    id: string;
    account_id: string;
    date: string;
    kind: ImportedWritten["kind"];
  }>(IMPORT_WRITTEN_SQL, [householdId, batchId]);
  return rows.map((r) => ({ transactionId: r.id, accountId: r.account_id, date: r.date, kind: r.kind }));
}

/** One page, newest first. */
export async function importNewest(
  q: ModuleQueryRunner,
  householdId: string,
  query: ImportedNewestQuery,
): Promise<readonly ImportedListed[]> {
  const { rows } = await q.query<{
    id: string;
    account_id: string;
    date: string;
    description: string | null;
    kind: ImportedListed["kind"];
    amount: string;
    currency: string;
  }>(
    `SELECT t.id, t.account_id, t.occurred_on::text AS date,
            COALESCE(NULLIF(t.description, ''), NULLIF(t.counterparty, ''), t.bank_description) AS description,
            ${KIND},
            t.amount::text AS amount, t.currency
       ${WRITTEN}
        AND ($3::date IS NULL OR (t.occurred_on, t.id) < ($3::date, $4::uuid))
      ORDER BY t.occurred_on DESC, t.id DESC
      LIMIT $5`,
    [householdId, query.batchId, query.after?.date ?? null, query.after?.id ?? null, query.limit],
  );
  return rows.map((r) => ({
    transactionId: r.id,
    accountId: r.account_id,
    date: r.date,
    description: r.description,
    kind: r.kind,
    amount: { amount: r.amount, currency: r.currency },
  }));
}

/**
 * IMP-16@PoC FR 3 (#674, #976 «відкочується»): how many rolled-back transactions of the batch still wait for their
 * journal reversal — the rows whose hand-off (`transactions.hand-off`, the reversal and its audit entry) is not done
 * yet: queued, running, or dead until the daily recovery puts it back. 0 — the journal has caught up with the
 * rollback (or the batch is not rolled back, or is another space's: the row policy and `household_id` show none).
 * Read only; a count only.
 */
export const REVERSALS_PENDING_SQL = `SELECT count(DISTINCT t.id)::int AS n
     FROM transactions t
     JOIN jobs j ON j.household_id = t.household_id AND j.name = 'transactions.hand-off' AND j.state <> 'done'
                AND lower(j.payload->>'transactionId') = t.id::text
    WHERE t.household_id = $1 AND t.import_batch_id = $2 AND t.rolled_back_at IS NOT NULL`;

export async function reversalsPending(
  q: ModuleQueryRunner,
  householdId: string,
  batchId: string,
): Promise<number> {
  const { rows } = await q.query<{ n: number }>(REVERSALS_PENDING_SQL, [householdId, batchId]);
  return rows[0]?.n ?? 0;
}

/**
 * ENG-07@engine FR 6, AC7: where an operation of the space came from, for module import-sessions; null — no such
 * operation (another space's or a rolled-back one too). The batch, file and row are null where the record keeps none.
 */
export interface ImportOrigin {
  readonly source: "manual" | "imported";
  readonly batchId: string | null;
  readonly fileId: string | null;
  readonly row: number | null;
}

export async function importOrigin(
  q: ModuleQueryRunner,
  householdId: string,
  transactionId: string,
): Promise<ImportOrigin | null> {
  const { rows } = await q.query<{
    source: ImportOrigin["source"];
    import_batch_id: string | null;
    import_file_id: string | null;
    import_row: number | null;
  }>(
    `SELECT source, import_batch_id, import_file_id, import_row
       FROM transactions WHERE household_id = $1 AND id = $2 AND rolled_back_at IS NULL`,
    [householdId, transactionId],
  );
  const r = rows[0];
  return r
    ? { source: r.source, batchId: r.import_batch_id, fileId: r.import_file_id, row: r.import_row }
    : null;
}

/**
 * IMP-08@main-flows FR 8 (issue #2687): the account's operations in the currency as the balance counts them (a pending, a
 * merged, a rolled-back one and a hidden manual one do not), dated up to `day` — the batch's own and those recorded more
 * than `ageMs` ago.
 */
export async function importWalletTotal(
  q: ModuleQueryRunner,
  householdId: string,
  query: {
    readonly accountId: string;
    readonly currency: string;
    readonly batchId: string;
    readonly day: string;
    readonly ageMs: number;
  },
): Promise<string> {
  const { rows } = await q.query<{ total: string }>(
    `SELECT COALESCE(SUM(amount), 0)::text AS total FROM transactions
      WHERE household_id = $1 AND account_id = $2 AND currency = $3 AND occurred_on <= $5::date
        AND rolled_back_at IS NULL AND merged_into IS NULL AND status <> 'pending'
        AND NOT (hidden AND source = 'manual')
        AND (import_batch_id = $4 OR created_at <= now() - $6::float8 * interval '1 millisecond')`,
    [householdId, query.accountId, query.currency, query.batchId, query.day, query.ageMs],
  );
  return rows[0]!.total;
}

/**
 * IMP-17@engine FR 6 (#2834): what the account holds now of a statement's «в обробці» operations, dated up to its end —
 * those written from `rows` of the batch's file and the ones `of` it had already, each followed along `merged_into` to
 * the transaction standing for it (a completed row replaces its pending one), once. Counted as the balance counts
 * (`importWalletTotal`); the record of a «Невдала» row is not followed and, «Очікує», counts nothing. The amounts are the
 * current ones. One merged with an operation the printed balance holds already — written from another row of the file, or
 * one of `printedOf` — counts nothing more. Read only; a sum only.
 */
export async function importOutsideSum(
  q: ModuleQueryRunner,
  householdId: string,
  query: {
    readonly accountId: string;
    readonly currency: string;
    readonly batchId: string;
    readonly batchFileId: string;
    readonly end: string;
    readonly rows: readonly number[];
    readonly of: readonly string[];
    readonly printedOf: readonly string[];
  },
): Promise<string> {
  const { rows } = await q.query<{ total: string }>(
    // UNION, not UNION ALL: a chain that came round to itself ends.
    `WITH RECURSIVE chain AS (
       SELECT id, merged_into, bank_status FROM transactions
        WHERE household_id = $1 AND import_batch_id = $2 AND import_file_id = $3 AND import_row = ANY($4::int[])
       UNION
       SELECT id, merged_into, bank_status FROM transactions WHERE household_id = $1 AND id = ANY($5::uuid[])
       UNION
       SELECT t.id, t.merged_into, t.bank_status FROM chain c
         JOIN transactions t ON t.household_id = $1 AND t.id = c.merged_into
        WHERE c.bank_status IS DISTINCT FROM 'failed'
     )
     SELECT COALESCE(SUM(t.amount), 0)::text AS total FROM transactions t
      WHERE t.household_id = $1 AND t.id IN (SELECT id FROM chain) AND t.account_id = $6 AND t.currency = $7
        AND t.occurred_on <= $8::date AND t.rolled_back_at IS NULL AND t.merged_into IS NULL
        AND t.status <> 'pending' AND NOT (t.hidden AND t.source = 'manual')
        AND NOT EXISTS (
          SELECT 1 FROM transactions p
           WHERE p.household_id = $1 AND (p.id = t.id OR p.merged_into = t.id) AND p.bank_status IS NULL
             AND (p.id = ANY($9::uuid[])
               OR (p.import_batch_id = $2 AND p.import_file_id = $3 AND p.import_row <> ALL($4::int[]))))`,
    [
      householdId,
      query.batchId,
      query.batchFileId,
      query.rows,
      query.of,
      query.accountId,
      query.currency,
      query.end,
      query.printedOf,
    ],
  );
  return rows[0]!.total;
}
