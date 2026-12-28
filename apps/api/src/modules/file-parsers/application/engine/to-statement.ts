// ENG-08@engine FR 16: the new engine's reading in the shape the import takes. Every fact about money — sum, date,
// currency, fee, balance, original sum, «pending» — comes from the new reading alone. The words about a row come from
// the old reading of the same row, told by its number and by its own cells: a wrong text beside a sum is an error.
import { Decimal } from "@willowsum/domain-kernel";

import { isReadRow, type StatementEvent } from "../../domain/events.ts";
import { wideSourceRow } from "../../domain/file-accounts.ts";
import type { BatchFlag } from "../../domain/review.ts";
import { FLAG_SEVERITY } from "../../domain/review.ts";
import { fileKind } from "../file-card.ts";
import type { StatementParse } from "../parse-statement.ts";
import { engineChecksOf } from "./review-rule.ts";
import { accountKey, accountsOfBlocks, keptOf, ownedBlocks, sheetNotesOfReading } from "./to-accounts.ts";
import { textDigest } from "./text.ts";
import type { EngineAccount, EngineOperation, EngineReading } from "./types.ts";

export interface EngineStatement {
  readonly parsed: StatementParse;
  /** The reading to keep sealed: no digest of a cell in it. */
  readonly engine: EngineReading;
  readonly review: boolean;
}

type Words = Pick<
  StatementEvent,
  | "description"
  | "legacyDescription"
  | "counterparty"
  | "reference"
  | "bankCategory"
  | "mcc"
  | "category"
  | "subcategory"
  | "transferMark"
  | "tags"
  | "note"
  | "operationId"
>;

const NO_WORDS: Words = { description: null, counterparty: null, reference: null };

/** The texts of the old row, or null unless each one printed in a cell stands in the new row's record. */
function wordsOf(old: StatementEvent | undefined, cells: readonly string[] | undefined): Words | null {
  if (!old || !cells) return null;
  const printed = [
    old.description,
    old.counterparty,
    old.reference,
    old.note,
    old.bankCategory,
    old.mcc,
    old.category,
    old.subcategory,
    old.transferMark,
    old.tags,
    old.operationId,
  ].filter((text): text is string => !!text);
  const here = new Set(cells);
  // Each part once: a hostile cell repeats one short part hundreds of times, and this runs outside the worker.
  const stands = (text: string): boolean =>
    here.has(textDigest(text)) || [...new Set(text.split(" · "))].every((part) => here.has(textDigest(part)));
  if (printed.length === 0 || !printed.every(stands)) return null;
  const {
    description,
    legacyDescription,
    counterparty,
    reference,
    bankCategory,
    mcc,
    category,
    subcategory,
    transferMark,
    tags,
    note,
    operationId,
  } = old;
  return Object.fromEntries(
    Object.entries({
      description,
      legacyDescription,
      counterparty,
      reference,
      bankCategory,
      mcc,
      category,
      subcategory,
      transferMark,
      tags,
      note,
      operationId,
    }).filter(([, value]) => value !== undefined),
  ) as unknown as Words;
}

const NO_FACTS = {
  valueDate: null,
  rate: null,
  currencyMark: null,
  balance: null,
  original: null,
  fee: null,
} as const;

/** `unsettled` — the currency of a row without one is still asked: no account lends it one. */
function eventOf(
  operation: EngineOperation,
  old: StatementEvent | undefined,
  unsettled: boolean,
): StatementEvent {
  const { row, date, amount, currency, fee, balance } = operation;
  const words = wordsOf(old, operation.cells);
  const absent = currency === null && unsettled;
  const original = operation.original as StatementEvent["original"];
  return {
    ...NO_FACTS,
    ...NO_WORDS,
    ...words,
    description: words?.description ?? operation.text,
    row,
    date,
    currency,
    ...(absent && { currencyAbsent: true as const }),
    legs: amount === null ? [] : [{ amount, currency }],
    // The engine's amount is what moved on the account: the fee is within it.
    ...(fee !== null && { fee: { amount: fee, currency }, feeIncluded: true }),
    balance,
    original,
    ...(operation.rateDate !== undefined && { rateDate: operation.rateDate }),
    ...(operation.pending && { bankStatus: "processing" as const }),
    flags: [
      ...(date === null ? (["date-unreadable"] as const) : []),
      ...(amount === null ? (["amount-unreadable"] as const) : []),
      ...(absent ? (["currency-missing"] as const) : []),
      ...(words && old!.flags.includes("text-cut") ? (["text-cut"] as const) : []),
    ],
  };
}

type Line = EngineReading["report"][number];

/** A row that may be an operation and is in no reading: it stays in view as a row nobody read. */
function unread(line: Line, old: StatementEvent | undefined): StatementEvent {
  const words = wordsOf(old, line.cells);
  return {
    ...NO_FACTS,
    ...NO_WORDS,
    ...words,
    description: words?.description ?? line.text ?? null,
    row: line.row,
    date: null,
    currency: null,
    currencyAbsent: true,
    legs: [],
    flags: ["date-unreadable", "amount-unreadable"],
  };
}

/**
 * The printed closing balance of the one table: where the engine proved it, or found that it does not agree — then the
 * person chooses whether the account takes it (IMP-17@engine FR 2).
 */
function closingOf(
  { tables, status, entered }: EngineReading,
  holds: EngineAccount["holds"] | null,
): string | null {
  // How a printed debt is signed is not proven here.
  if (holds === "debt" || tables.length !== 1 || status.groups.length !== 1) return null;
  const [group] = status.groups as [EngineReading["status"]["groups"][number]];
  if (!group.status.startsWith("verified") && group.status !== "mismatch") return null;
  // ENG-07@engine FR 12: the typed figure is the bank's closing balance.
  return entered?.closing ?? group.closing;
}

/** The file's row of an old event: a table with a column per account numbers its events by row and column. */
function fileRowOf({ checks }: StatementParse): (row: number) => number {
  const found = checks.accounts;
  return found?.source === "wide" ? (row) => wideSourceRow(row, found.accounts.length) : (row) => row;
}

/**
 * The accounts of the old reading that are its misreading of the balance column: every sum of one stands on a row the
 * new reading takes as an operation and is that row's balance, whatever its sign, and no such balance is left without
 * one: a real account may meet the balance on a row or two. None while the column is asked, and none where a cell or a
 * head line names the account of a row: only a table with a column per account takes a column of balances for one.
 */
function explainedByReading(
  old: StatementParse,
  reading: EngineReading,
  fileRow: (row: number) => number,
): ReadonlySet<string> {
  const found = old.checks.accounts;
  if (found?.source !== "wide" || reading.open.some(({ field }) => field === "balance")) return new Set();
  const balances = new Map(
    reading.tables.flatMap((table) =>
      table.operations.map(({ row, balance }) => [row, balance === null ? null : new Decimal(balance).abs()]),
    ),
  );
  const printed = [...balances.values()].filter((balance) => balance !== null).length;
  const other = new Set<string>();
  const explained = new Map<string, number>();
  for (const { account, row, legs } of old.events.events) {
    if (account === undefined) continue;
    const balance = balances.get(fileRow(row));
    if (legs.length !== 1 || !balance || !new Decimal(legs[0]!.amount).abs().equals(balance))
      other.add(account);
    else explained.set(account, (explained.get(account) ?? 0) + 1);
  }
  return new Set([...explained].flatMap(([key, rows]) => (rows === printed && !other.has(key) ? [key] : [])));
}

/** The sums of one column of a wide table, in the file's order: one sum on each of its rows, in one currency. */
interface Column {
  readonly currency: string | null;
  readonly rows: number[];
  readonly sums: Decimal[];
}

/** The columns by account key; one whose events are not such a column is left out. */
function columnsOf(old: StatementParse, fileRow: (row: number) => number): ReadonlyMap<string, Column> {
  const columns = new Map<string, Column>();
  const not = new Set<string>();
  for (const { account, row, legs } of old.events.events) {
    if (account === undefined) continue;
    const [leg] = legs;
    const at = fileRow(row);
    const column = columns.get(account) ?? { currency: leg?.currency ?? null, rows: [], sums: [] };
    columns.set(account, column);
    if (legs.length !== 1 || leg!.currency !== column.currency || at <= (column.rows.at(-1) ?? 0))
      not.add(account);
    else {
      column.rows.push(at);
      column.sums.push(new Decimal(leg!.amount));
    }
  }
  for (const account of not) columns.delete(account);
  return columns;
}

/**
 * The accounts of a table with a column per account that the old events alone prove to be the running balance of another
 * one: the same rows, at least 3, and between each two of them the column changes by the other's sum of the later row
 * (oldest first) or of the earlier one (newest first). A column that never changes proves nothing, one with fewer than 3
 * different sums other than zero explains none (ENG-06@engine FR 4: a fixed monthly transfer beside sums that grow by it
 * is two accounts), and a column that is itself a balance proves none — so two that prove each other stay. Each column is
 * looked up by its text: one pass.
 */
function runningBalances(
  old: StatementParse,
  fileRow: (row: number) => number,
  discarded: ReadonlySet<string>,
): ReadonlySet<string> {
  if (old.checks.accounts?.source !== "wide") return new Set();
  const columns = columnsOf(old, fileRow);
  const keyOf = ({ currency, rows }: Column, sums: readonly Decimal[]) =>
    `${currency}|${rows.join(",")}|${sums.map((sum) => sum.toFixed()).join(",")}`;
  const changes = [...columns].flatMap(([account, column]) => {
    const { rows, sums } = column;
    const steps = sums.slice(1).map((sum, at) => sum.minus(sums[at]!));
    if (rows.length < 3 || steps.every((step) => step.isZero())) return [];
    const back = steps.map((step) => step.negated());
    return [{ account, forward: keyOf(column, steps), back: keyOf(column, back) }];
  });
  const varied = ({ sums }: Column) =>
    new Set(sums.flatMap((sum) => (sum.isZero() ? [] : [sum.toFixed()]))).size >= 3;
  /** For each change that a column explains, the columns that do; `from` picks the sums of the later or earlier rows. */
  const explaining = (from: 0 | 1, usable: (account: string) => boolean) => {
    const found = new Map<string, string[]>();
    for (const [account, column] of columns) {
      if (!usable(account) || !varied(column)) continue;
      const key = keyOf(column, column.sums.slice(from, column.sums.length - 1 + from));
      const same = found.get(key);
      if (same) same.push(account);
      else found.set(key, [account]);
    }
    return found;
  };
  const balancesAmong = (usable: (account: string) => boolean): Set<string> => {
    const later = explaining(1, usable);
    const earlier = explaining(0, usable);
    // The column itself is at most once in each list, so the search ends at the first or the second entry.
    const another = (list: string[] | undefined, account: string) => !!list?.some((key) => key !== account);
    return new Set(
      changes.flatMap(({ account, forward, back }) =>
        another(later.get(forward), account) || another(earlier.get(back), account) ? [account] : [],
      ),
    );
  };
  const balances = balancesAmong(() => true);
  return balancesAmong((account) => !balances.has(account) && !discarded.has(account));
}

/** The accounts of the old reading that are a misreading of the balance column, by either proof. */
function balanceAccounts(
  old: StatementParse,
  reading: EngineReading,
  fileRow: (row: number) => number,
): ReadonlySet<string> {
  const explained = explainedByReading(old, reading, fileRow);
  return new Set([...explained, ...runningBalances(old, fileRow, explained)]);
}

const KEPT_FLAGS = new Set<BatchFlag["code"]>(["formula-cells", "hidden-sheets", "foreign-account"]);

/** The file's account as detected, with the new reading's one currency or none. */
function withCurrency(
  detected: NonNullable<StatementParse["checks"]["detected"]>,
  currency: string | null,
): NonNullable<StatementParse["checks"]["detected"]> {
  const rest: { currency?: string } = { ...detected };
  delete rest.currency;
  return { ...(rest as typeof detected), ...(currency !== null && { currency }) };
}

/** The entry without the digests: they serve the check of the old texts alone. */
function withoutCells<T extends { readonly cells?: readonly string[] }>(entry: T): Omit<T, "cells"> {
  const kept: { cells?: readonly string[] } = { ...entry };
  delete kept.cells;
  return kept as Omit<T, "cells">;
}

/**
 * The statement the import goes on with, from a reading that was not refused. Null — the old reading names more accounts
 * than the new one sees, its balance column taken for an account not counted: the old one stands, and «Рахунки» asks
 * for each of its accounts.
 */
export function statementOfEngine(
  old: StatementParse,
  reading: EngineReading,
  holds: EngineAccount["holds"] | null,
  /** The person's answers in force are not empty (ENG-07@engine FR 9). */
  answered = false,
  /** ENG-05@engine FR 10: the currency the person chose for the account, a new one's too. */
  chosen: string | null = null,
): EngineStatement | null {
  const fileRow = fileRowOf(old);
  const misread = balanceAccounts(old, keptOf(reading), fileRow);
  const named = (old.checks.accounts?.accounts.length ?? 0) - misread.size;
  if (named > Math.max(1, reading.blocks.length)) return null;
  const owned = ownedBlocks(reading);
  const several = owned.length > 1;
  const kept = keptOf(reading);
  const accountOf = (block: number | null) =>
    several && block !== null ? { account: accountKey(block) } : {};
  const before = new Map(
    old.events.events.flatMap((event) =>
      event.account !== undefined && misread.has(event.account)
        ? []
        : [[misread.size > 0 ? fileRow(event.row) : event.row, event] as const],
    ),
  );
  const operations = kept.tables.flatMap((table) => table.operations);
  const counted = new Set(operations.map(({ record }) => record));
  // No account and no chosen currency, or a currency the file leaves open: nothing is lent. Of several accounts each
  // takes its rows by its own decision, which lends the currency.
  const unsettled =
    (!several && holds === null && chosen === null) || reading.open.some(({ field }) => field === "currency");
  const events = [
    ...operations.map((operation) => ({
      ...eventOf(operation, before.get(operation.row), unsettled),
      ...accountOf(operation.block),
    })),
    ...kept.report.flatMap((line) =>
      line.cells && !counted.has(line.record)
        ? [{ ...unread(line, before.get(line.row)), ...accountOf(line.block) }]
        : [],
    ),
  ].sort((a, b) => a.row - b.row);
  const currencies = [...new Set(events.flatMap(({ currency }) => currency ?? []))].sort();
  const currency = currencies.length === 1 ? currencies[0]! : null;
  const days = events.flatMap((event) => (event.bankStatus ? [] : (event.date ?? []))).sort();
  // One printed figure is not the balance of several accounts.
  const closing = several ? null : closingOf(kept, holds);
  const engine = engineChecksOf(kept, answered, several);
  const review = engine.review !== null || engine.open.length > 0;
  const mismatch = reading.status.status === "mismatch";
  const difference = reading.status.groups.find(({ status }) => status === "mismatch")?.difference?.value;
  const flags: BatchFlag[] = [
    ...old.checks.flags.filter(({ code }) => KEPT_FLAGS.has(code)),
    // IMP-17@engine FR 1: a mismatch waits for the balance choice, whether or not a balance can be set.
    ...(mismatch
      ? [
          {
            code: "checksum-mismatch" as const,
            severity: FLAG_SEVERITY["checksum-mismatch"],
            ...(difference !== undefined && { difference }),
          },
        ]
      : closing === null
        ? [{ code: "balance-not-checked" as const, severity: FLAG_SEVERITY["balance-not-checked"] }]
        : []),
  ];
  const { card, detected, account, userColumns } = old.checks;
  const sheets = sheetNotesOfReading(reading);
  return {
    parsed: {
      ...old,
      events: { events, currencies, country: old.events.country },
      checks: {
        currency,
        ...(currencies.length > 1 && { currencies }),
        figures: {
          opening: null,
          closing: null,
          debitTotal: null,
          creditTotal: null,
          operations: null,
          period: null,
          currency: null,
          rows: [],
        },
        controls: [],
        bounds: {
          start: days[0] ?? null,
          end: days.at(-1) ?? null,
          opening: null,
          closing,
          currency,
          // A person's figure is no evidence for another file.
          ...(reading.entered && closing !== null && { closingEntered: true as const }),
        },
        account,
        signs: { rows: [], unconfirmed: [], card: null },
        clarifications: [],
        flags,
        cardDebt: null,
        ...(several && { accounts: accountsOfBlocks(owned, events) }),
        ...(card && {
          card: {
            ...card,
            // The accounts of the old reading made a table of the file; one of them was none.
            ...(misread.size > 0 &&
              fileKind({
                userColumns: userColumns ?? [],
                multiAccount: several,
                bank: detected?.bank !== undefined,
              })),
            period: days.length > 0 ? { from: days[0]!, to: days.at(-1)! } : null,
            rows: { parsed: events.filter(isReadRow).length, inTable: events.length },
          },
        }),
        ...(detected && { detected: withCurrency(detected, currency) }),
        ...(userColumns && { userColumns }),
        ...(sheets.length > 0 && { sheets }),
        engine,
      },
    },
    engine: {
      ...reading,
      report: reading.report.map(withoutCells),
      tables: reading.tables.map((table) => ({
        ...table,
        operations: table.operations.map(withoutCells),
      })),
    },
    review,
  };
}
