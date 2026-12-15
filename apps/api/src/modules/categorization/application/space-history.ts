import type { HistoryRowsSource, HistorySourceRow } from "./derivations.ts";
import type { RuleInputRow } from "./rules.ts";

/**
 * BUD-21@main-flows FR 4, FR 5 (G7 part 2): the learning set of the derivation is the whole space's history — every
 * eligible transaction whose category has the source «з файлу», over the whole period, not the rows of one file. The
 * ids come from the module's own table (`transaction_categories`), the transaction itself from module transactions'
 * rule inputs (read only). Eligible are the transactions the rules see (`eligible`: not hidden, not a transfer pair,
 * not split, not merged away). G7 part 5 adds the rest of FR 5: the rows the user's table marked as transfers
 * (`tableTransfers`; paired or one-sided, they count as transfers and never as a category) and the tags of the rows
 * (their names, in order). Everything is read for one space; a tag or a transfer of another space never gets in.
 */
export interface SpaceHistoryPorts {
  /**
   * The transactions of the space with a category from the file, by transaction id, the ones after `after` first,
   * at most `limit` (a keyset page: the same transactions, the same order, every time).
   */
  fileCategorised(
    householdId: string,
    after: string | null,
    limit: number,
  ): Promise<readonly { readonly transactionId: string; readonly categoryId: string }[]>;
  /**
   * The rows the user's table marked as transfers (shown, not split, not merged away), by transaction id, the ones
   * after `after` first, at most `limit`; absent — the space has no such reads (a test double).
   */
  tableTransfers?(householdId: string, after: string | null, limit: number): Promise<readonly string[]>;
  inputs(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, RuleInputRow>>;
}

/** Transactions are read this many at a time. */
export const SPACE_HISTORY_PAGE = 1000;

const byCodePoints = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** The rows of the learning set: by date, then transaction id; `row` is the 1-based place in that order. */
export async function spaceLearningRows(
  ports: SpaceHistoryPorts,
  householdId: string,
): Promise<HistorySourceRow[]> {
  const found: { id: string; categoryId: string | null; transfer: boolean; input: RuleInputRow }[] = [];
  const transferIds = new Set<string>();
  let after: string | null = null;
  if (ports.tableTransfers) {
    for (;;) {
      const ids: readonly string[] = await ports.tableTransfers(householdId, after, SPACE_HISTORY_PAGE);
      if (ids.length === 0) break;
      const inputs = await ports.inputs(householdId, ids);
      for (const id of ids) {
        const input = inputs.get(id);
        if (input?.tableTransfer === true) {
          transferIds.add(id);
          found.push({ id, categoryId: null, transfer: true, input });
        }
      }
      after = ids[ids.length - 1]!;
      if (ids.length < SPACE_HISTORY_PAGE) break;
    }
    after = null;
  }
  for (;;) {
    const page = await ports.fileCategorised(householdId, after, SPACE_HISTORY_PAGE);
    if (page.length === 0) break;
    const inputs = await ports.inputs(
      householdId,
      page.map((p) => p.transactionId),
    );
    for (const p of page) {
      const input = inputs.get(p.transactionId);
      // A row the table marked as a transfer is a transfer, never the category it may also carry.
      if (input?.eligible && !transferIds.has(p.transactionId)) {
        found.push({ id: p.transactionId, categoryId: p.categoryId, transfer: false, input });
      }
    }
    after = page[page.length - 1]!.transactionId;
    if (page.length < SPACE_HISTORY_PAGE) break;
  }
  found.sort((a, b) => byCodePoints(a.input.date, b.input.date) || byCodePoints(a.id, b.id));
  return found.map(({ categoryId, transfer, input }, i) => ({
    row: i + 1,
    date: input.date,
    amount: input.amount,
    currency: input.currency,
    counterparty: input.counterparty,
    description: input.bankDescription ?? null,
    // The statement's text may hold an account or card number: the learning set shows no text of a transaction.
    shown: null,
    accountId: input.accountId,
    categoryId,
    transfer,
    tags: input.tags ?? [],
    mcc: input.mcc ?? null,
    texts: [input.counterparty ?? "", input.bankDescription ?? ""],
  }));
}

/**
 * The derivation's source with the space's learning set: a stored history batch still decides whether the run exists
 * (`existing`); its rows are the space's transactions «з файлу» (FR 5). A space with none yet (a history file of the
 * earlier flow, not imported as transactions) keeps the file's own rows.
 */
export function withSpaceLearningSet(base: HistoryRowsSource, ports: SpaceHistoryPorts): HistoryRowsSource {
  return {
    existing: base.existing,
    async rows(householdId, batchId) {
      if (!(await base.existing(householdId, [batchId])).has(batchId)) return null;
      const space = await spaceLearningRows(ports, householdId);
      return space.length > 0 ? space : base.rows(householdId, batchId);
    },
  };
}
