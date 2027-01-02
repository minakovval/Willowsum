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
  const conflict = operation.columnCurrency;
  // A row its own column contradicts is lent no account's currency.
  const absent = currency === null && (unsettled || conflict !== undefined);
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
    ...(conflict && { currencyMark: { text: conflict.row, candidates: [...conflict.codes, conflict.row] } }),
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
      ...(conflict ? (["currency-ambiguous"] as const) : []),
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

/**
 * IMP-08@main-flows FR 8: the balance after the last row, of an export that prints one beside every row and no figure of
 * the whole. ENG-07@engine FR 13 leaves it «unverified» only for the end row of the chain, so it proves nothing about the
 * file (no closing balance), yet it is what a new account holds. Money of the one account of a file read in full.
 */
function closingOfRows(
  { tables, status, entered, report, unplaced }: EngineReading,
  holds: EngineAccount["holds"] | null,
): string | null {
  if (holds === "debt" || tables.length !== 1 || status.groups.length !== 1 || entered?.closing) return null;
  // A row nobody read may stand after the last balance.
  if (unplaced.length > 0 || report.some((line) => line.class === "unrecognised")) return null;
  // IMP-01@engine FR 3: a «pending» row's balance is not in the chain, yet the row is written to the account.
  if (tables[0]!.operations.some(({ pending }) => pending)) return null;
  const [group] = status.groups as [EngineReading["status"]["groups"][number]];
  if (group.status !== "unverified" || group.reason !== "not-covered") return null;
  const chain = group.checks.find(({ kind }) => kind === "balance-chain");
  // Every row outside the chain is an end row.
  const ends = new Set(group.unreconciled);
  return chain?.state === "passed" && chain.unlinked.every((record) => ends.has(record))
    ? group.closing
    : null;
}

/**
 * What the old reading says the account moved by: a fee its figures show beside the amount is taken off (IMP-02@poc
 * FR 5). Null — it read no sum, or cannot tell whether the fee is in it.
 */
function movedBy({ legs: [leg], fee, feeIncluded }: StatementEvent): Decimal | null {
  if (!leg || (fee && feeIncluded === undefined)) return null;
  return new Decimal(leg.amount).minus(fee && !feeIncluded ? fee.amount : 0);
}

/**
 * IMP-17@poc FR 3: whether a balance is money, a debt or a running total is told by the old reading alone, and it says
 * so only of columns it read: without the amounts or the balance it has no doubt to tell, which proves nothing.
 */
function meaningRead(old: StatementParse, operations: readonly EngineOperation[]): boolean {
  if (old.checks.bounds.balanceUnclear) return false;
  // Its amounts must be those that move the balance: of two columns of sums it may have read the other one.
  const chains = old.checks.controls.filter(({ kind }) => kind === "balance-chain");
  if (chains.length === 0 || chains.some(({ status }) => status !== "verified")) return false;
  const fileRow = fileRowOf(old);
  const read = new Map(old.events.events.map((event) => [fileRow(event.row), event] as const));
  return operations.every(({ row, amount, balance }) => {
    const event = read.get(row);
    if (event === undefined || amount === null) return false;
    // No balance stands before the oldest row, so neither chain checks its sum: the two readings must agree on each.
    if (!movedBy(event)?.equals(amount)) return false;
    return balance === null || (event.balance !== null && new Decimal(event.balance).equals(balance));
  });
}

/** The file's row of an old event: a table with a column per account numbers its events by row and column. */
function fileRowOf({ checks }: StatementParse): (row: number) => number {
  const found = checks.accounts;
  return found?.source === "wide" ? (row) => wideSourceRow(row, found.accounts.length) : (row) => row;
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
 * The statement the import goes on with, from a reading that was not refused. The old reading never replaces it: the
 * accounts are the new reading's, and what it cannot decide stays open for the card.
 */
export function statementOfEngine(
  old: StatementParse,
  reading: EngineReading,
  holds: EngineAccount["holds"] | null,
  /** The person's answers in force are not empty (ENG-07@engine FR 9). */
  answered = false,
  /** ENG-05@engine FR 10: the currency the person chose for the account, a new one's too. */
  chosen: string | null = null,
): EngineStatement {
  const owned = ownedBlocks(reading);
  // The rows of one account go where the file was uploaded only if that is their owner.
  const several = owned.length > 1 || owned.some(({ elsewhere }) => elsewhere);
  const kept = keptOf(reading);
  const accountOf = (block: number | null) =>
    several && block !== null ? { account: accountKey(block) } : {};
  const fileRow = fileRowOf(old);
  // The words alone; the columns of a wide table print the same ones on a row.
  const before = new Map(old.events.events.map((event) => [fileRow(event.row), event] as const));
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
  // Rows nobody read yet carry no currency; the file's column may still say the account's.
  const currency =
    currencies.length === 1
      ? currencies[0]!
      : currencies.length === 0
        ? (reading.unreadCurrency ?? null)
        : null;
  const days = events.flatMap((event) => (event.bankStatus ? [] : (event.date ?? []))).sort();
  // One printed figure is not the balance of several accounts.
  const closing = several ? null : closingOf(kept, holds);
  const asking = reading.open.some(({ blocks }) => blocks);
  const afterRows = several || asking || closing !== null ? null : closingOfRows(kept, holds);
  // IMP-17@poc FR 3: a balance which may be a debt or a running total is not offered.
  const offered = afterRows !== null && meaningRead(old, operations) ? afterRows : null;
  const asked = engineChecksOf(kept, answered, several);
  // Rows of a table no account was told of yet are not the skipped account's: the file still asks about them.
  const unreadSheet = (reading.skippedSheets ?? []).some(({ reason }) => reason === "rows-unread");
  const engine =
    reading.blocks.length > 0 && owned.length === 0 && events.length === 0 && !unreadSheet
      ? { open: [], systemAnswered: asked.systemAnswered, review: null, skipped: true as const }
      : asked;
  const review = engine.review !== null || engine.open.length > 0;
  const mismatch = reading.status.status === "mismatch";
  const difference = reading.status.groups.find(({ status }) => status === "mismatch")?.difference?.value;
  const mismatches = reading.status.groups.flatMap(({ status, currency, difference, looks }, group) =>
    status === "mismatch" && difference
      ? [
          {
            group,
            currency,
            kind: difference.kind,
            value: difference.value,
            // A figure the person typed is theirs to answer for.
            ...(looks && !reading.entered && { looks }),
          },
        ]
      : [],
  );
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
          ...(offered !== null && { closingOfRows: offered }),
          // The engine's equation leaves the «в обробці» rows out, so no closing balance of it holds them.
          ...(events.some(({ bankStatus, legs }) => bankStatus === "processing" && legs.length > 0) && {
            pendingRows: "outside" as const,
          }),
          ...(closing === null &&
            !old.checks.bounds?.balanceUnclear &&
            operations.every(({ balance }) => balance === null) && { noBalances: true as const }),
          // A person's figure is no evidence for another file.
          ...(reading.entered && closing !== null && { closingEntered: true as const }),
        },
        account,
        signs: { rows: [], unconfirmed: [], card: null },
        clarifications: [],
        flags,
        cardDebt: null,
        ...(several && {
          accounts: accountsOfBlocks(
            owned,
            events,
            asked.open.some(({ table }) => table !== null),
          ),
        }),
        ...(card && {
          card: {
            ...card,
            // The accounts of the old reading made a table of the file; the file's are the new reading's.
            ...(old.checks.accounts &&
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
        engine: { ...engine, ...(mismatches.length > 0 && { mismatches }) },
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
