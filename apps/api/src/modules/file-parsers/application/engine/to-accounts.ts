// ENG-05@engine FR 9, FR 12, IMP-15@engine FR 2: the accounts and the sheets the new engine told apart, in the shape the
// «Рахунки» step and the file's card take. Pure; a number is kept by its last 4 characters alone.
import type { StatementEvent } from "../../domain/events.ts";
import {
  accountDisplayName,
  withReadRows,
  withRowCurrencies,
  type FileAccounts,
} from "../../domain/file-accounts.ts";
import type { EngineReading } from "./types.ts";

type Block = EngineReading["blocks"][number];

/** The accounts of the file that are taken: of a skipped one nothing is (ENG-05@engine AC 14). */
export const ownedBlocks = ({ blocks }: EngineReading) =>
  blocks.filter((block) => block.owner.value !== "skip");

/** The reading without the operations and the report lines of skipped accounts; a line of no told account stays. */
export function keptOf(reading: EngineReading): EngineReading {
  const owned = new Set(ownedBlocks(reading).map(({ id }) => id));
  const skipped = new Set(reading.blocks.flatMap(({ id }) => (owned.has(id) ? [] : [id])));
  if (skipped.size === 0) return reading;
  const kept = ({ block }: { readonly block: number | null }) => block === null || !skipped.has(block);
  return {
    ...reading,
    // A table of a skipped account alone is no table of the statement.
    tables: reading.tables.flatMap((table) => {
      const operations = table.operations.filter(kept);
      return operations.length === 0 && table.operations.length > 0 ? [] : [{ ...table, operations }];
    }),
    report: reading.report.filter(kept),
  };
}

/** By the block, not by its place: skipping one account leaves the keys, and the decisions, of the others. */
export const accountKey = (block: number): string => `a${block}`;

export function accountsOfBlocks(
  blocks: readonly Block[],
  events: readonly StatementEvent[],
  /** A table's question is open: its rows are not read yet, and still the accounts' rows (ENG-08@engine AC 12). */
  unread = false,
): FileAccounts {
  // One pass over the rows, however many accounts there are.
  const dates = new Map<string, string[]>();
  const firsts = new Map<string, number>();
  for (const { account, date, row } of events) {
    if (account === undefined) continue;
    firsts.set(account, Math.min(row, firsts.get(account) ?? row));
    if (!date) continue;
    const list = dates.get(account);
    if (list) list.push(date);
    else dates.set(account, [date]);
  }
  const accounts = blocks.map((block) => {
    const key = accountKey(block.id);
    const days = (dates.get(key) ?? []).sort();
    const name =
      block.name ??
      (block.last4 === null ? block.sheets.join(", ") || `#${block.id + 1}` : `…${block.last4}`);
    return {
      key,
      name: accountDisplayName(name),
      source: "block" as const,
      currency: block.currency,
      period: days.length > 0 ? { from: days[0]!, to: days.at(-1)! } : null,
      rowCount: 0,
      ...(firsts.has(key) && { firstRow: firsts.get(key)! }),
    };
  });
  const unassigned = events.filter((e) => e.account === undefined).length;
  const summary = withRowCurrencies(withReadRows({ source: "block", accounts, unassigned }, events), events);
  if (!unread) return summary;
  const rows = new Map(blocks.map((block) => [accountKey(block.id), block.rows]));
  return { ...summary, accounts: summary.accounts.map((a) => ({ ...a, rowCount: rows.get(a.key)! })) };
}

/** IMP-15@engine AC 1: the sheets read as one table with an earlier one, and those with no transaction. */
export function sheetNotesOfReading({ blocks, skippedSheets = [] }: EngineReading) {
  const first = new Set(blocks.map(({ sheets }) => sheets[0]));
  const later = new Set(blocks.flatMap(({ sheets }) => sheets.slice(1)).filter((sheet) => !first.has(sheet)));
  return [
    ...[...later].map((sheet) => ({ sheet, reason: "continuation" as const })),
    // «rows-unread» is no «no transactions»: such a sheet holds the file in review instead.
    ...skippedSheets.flatMap(({ name, reason }) =>
      reason === "no-operations" || reason === "sheet-empty"
        ? [{ sheet: name, reason: "no-transactions" as const }]
        : [],
    ),
  ];
}
