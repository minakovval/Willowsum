// ENG-08@engine FR 6: what the new engine read in one file of a batch, with the person's answers in force — as it is
// shown: no digest, and no whole account number, IBAN or card number in any text of the file.
import { Decimal } from "@willowsum/domain-kernel";
import {
  EVENT_LIMITS,
  type EngineAnswers,
  type EngineReading,
  type FormatSignature,
} from "../../file-parsers/index.ts";
import { accountFor, maskCells } from "../domain/index.ts";
import { contradicting, type RememberedField, type RememberedTable } from "./account-memory.ts";
import { BatchNotFoundError, BatchStateErrorFor } from "./batches.ts";
import { without } from "./engine-answers.ts";
import { parsePurpose, storedAnswers, type SealedParse } from "./parse.ts";
import type { ReparseContext } from "./reparse.ts";
import type { FileReview } from "./review.ts";
import { orderByTemplates, type OrderedVariant } from "./template-order.ts";

/** An id of the app: its digit groups are not a number of the person's. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A number too long for the mask (an account without its country code) keeps its last 4 digits too. */
const masked = (text: string): string =>
  ID.test(text) ? text : maskCells([text])[0]!.replace(/\d{12,}/g, (run) => `…${run.slice(-4)}`);

const MONEY = new Set(["amount", "magnitude", "fee", "balance", "expected", "difference"]);
const SUM = /^-?\d{1,11}\.\d+$/;

/** A decimal of the reading itself: with its fraction it is a sum however long, never an account or card number. */
const READ_SUM = /^-?\d+\.\d+$/;

/** A row's words are its cells joined: masked as cells, so a number written over several of them is found. */
const maskedWords = (text: string): string =>
  masked(maskCells(text.split(EVENT_LIMITS.descriptionJoin)).join(EVENT_LIMITS.descriptionJoin));

/**
 * Every text masked but the money keys' decimals that `sum` takes (by default under 12 whole digits, longer may be a
 * card's); keys stay.
 */
function maskedAll<T>(value: T, sum: RegExp = SUM): T {
  if (typeof value === "string") return masked(value) as T;
  if (Array.isArray(value)) return value.map((inner) => maskedAll(inner, sum)) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      typeof inner === "string" && key === "text"
        ? maskedWords(inner)
        : MONEY.has(key) && typeof inner === "string" && sum.test(inner)
          ? inner
          : maskedAll(inner, sum),
    ]),
  ) as T;
}

/** ENG-08@engine FR 2: a row the card shows, by the engine's record; `row` is the number the review uses. */
export interface EngineShownLine {
  readonly record: number;
  readonly row: number;
  readonly text: string | null;
}

/** ENG-08@engine FR 2: a read's sums as plain decimal text — a sealed Decimal below 0.0000001 is written with
 * an exponent, which the screen's formatter does not take. */
export function plainMoney<T>(value: T): T {
  if (Array.isArray(value)) return value.map(plainMoney) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      MONEY.has(key) && typeof inner === "string" ? new Decimal(inner).toFixed() : plainMoney(inner),
    ]),
  ) as T;
}

type Table = EngineReading["tables"][number];

/** The rows named by an example or a variant's reads. A record the reading keeps no row of is left out. */
function linesOf({ open, tables, report, blocks }: EngineReading): EngineShownLine[] {
  const named = new Set<number>(blocks.flatMap((block) => block.example ?? []));
  for (const field of open) {
    if (field.example !== null) named.add(field.example);
    for (const variant of field.variants)
      for (const read of (variant.reads ?? []) as readonly ({ record: number } | null)[])
        if (read) named.add(read.record);
  }
  const known = new Map<number, EngineShownLine>();
  for (const { record, row, text } of [...report, ...tables.flatMap((table) => table.operations)])
    if (named.has(record)) known.set(record, { record, row, text: text ?? known.get(record)?.text ?? null });
  return [...known.values()].sort((a, b) => a.record - b.record);
}

/** ENG-08@engine AC 12: while no column is a sum the engine makes no block; the file's unread rows are one account's. */
function blocksOf({ blocks, report }: EngineReading): EngineReading["blocks"] {
  if (blocks.length > 0) return blocks;
  const rows = report.filter((line) => line.class === "operation" || line.class === "unrecognised");
  if (rows.length === 0) return blocks;
  const owner = { value: null, basis: "open" };
  const none = { id: 0, name: null, last4: null, sheets: [], currency: null, owner, records: 0, marks: [] };
  return [{ ...none, rows: rows.length, example: rows[0]!.record }];
}

/** ENG-08@engine FR 2: rows an answer about each table touches — its operations and the report's operation and
 * unrecognised rows. One pass: a hostile file holds tens of thousands of tables, and this runs in the API. */
export function rowCounts({ tables, report }: EngineReading): number[] {
  const found = new Map(tables.map((t) => [t.firstRecord, new Set(t.operations.map((o) => o.record))]));
  const firsts = [...found.keys()].sort((a, b) => a - b);
  const records = report.flatMap((l) =>
    l.class === "operation" || l.class === "unrecognised" ? [l.record] : [],
  );
  let at = -1;
  for (const record of records.sort((a, b) => a - b)) {
    while (at + 1 < firsts.length && firsts[at + 1]! <= record) at++;
    if (at >= 0) found.get(firsts[at]!)!.add(record);
  }
  return tables.map((t) => found.get(t.firstRecord)!.size);
}

/** ENG-09@engine FR 3: what memory offers for one table, as the card is given it. */
export interface ShownRemembered extends Omit<RememberedTable, "fields" | "format" | "number"> {
  readonly format: RememberedTable["format"] & { readonly number: number };
  readonly fields: readonly (Pick<RememberedField, "field" | "answers" | "mark"> & {
    /** The field is not open yet: it opens once the offers before it are answered. */
    readonly afterHints?: true;
  })[];
}

/** The fields of the file, not of a table. */
const OF_FILE = new Set(["encoding", "delimiter"]);
/** The answer a mark is about, where a variant of another field may settle it too. */
const SETTLES: Readonly<Record<string, keyof NonNullable<EngineAnswers["tables"]>[string]>> = {
  "date-order": "dateOrder",
  "primary-date": "primaryDate",
  direction: "direction",
  amount: "roles",
  balance: "roles",
  "balance-meaning": "moneyOrDebt",
};
const lastWord = (answers: EngineAnswers, table: number) =>
  answers.tables?.[String(table)]?.states?.at(-1)?.value;

/**
 * ENG-09@engine FR 3, FR 4, FR 9: the offers of fields the person sees open; a table left with none is not told. «Differs
 * this time» is told also where its answer is settled inside another field's variants (AC 10: the direction). A field
 * the file contradicts memory in is told though it is not open (FR 3, FR 4).
 *
 * An offer found under hints is told before its field opens, so that one confirmation answers all (AC 1): only where
 * every offer of the table that needs no hint is told, as it may stand on any of them.
 */
export function shownRemembered(
  open: EngineReading["open"],
  remembered: readonly RememberedTable[],
): ShownRemembered[] {
  // Looked up, never searched once per table: a hostile file holds tens of thousands of tables, and this runs in the API.
  const at = (...parts: readonly unknown[]) => JSON.stringify(parts);
  const asks = new Set<string>();
  const settled = new Set<string>();
  for (const { field, table, variants } of remembered.length > 0 ? open : []) {
    asks.add(at(field, table));
    for (const { answers } of variants) {
      if (field === "state" && table !== null) asks.add(at(field, table, lastWord(answers, table)));
      for (const [own, given] of Object.entries(answers.tables ?? {}))
        for (const [key, value] of Object.entries(given)) if (value !== undefined) settled.add(at(own, key));
    }
  }
  return remembered.flatMap(({ fields, format, number, ...header }) => {
    const isOffer = ({ mark, answers }: RememberedField) =>
      mark === "as-previous" && Object.keys(answers).length > 0;
    const isSeen = ({ field, answers, mark, contradicts }: RememberedField) => {
      const byWord = field === "state" && mark !== "format-changed";
      const table = OF_FILE.has(field) ? null : header.table;
      const asked = asks.has(byWord ? at(field, table, lastWord(answers, header.table)) : at(field, table));
      const inside = mark === "differs-this-time" && settled.has(at(String(header.table), SETTLES[field]));
      return asked || inside || contradicts === true;
    };
    const first = fields.filter((f) => isOffer(f) && !f.underHints);
    const ready = first.length > 0 && first.every(isSeen);
    const served = new Map(
      fields.flatMap((entry) => {
        const seen = isSeen(entry);
        if (!seen && !(ready && entry.underHints && isOffer(entry))) return [];
        const { field, answers, mark } = entry;
        const offer = { field, answers, mark, ...(!seen && { afterHints: true as const }) };
        // Several words of a changed column are one mark.
        return [[JSON.stringify(offer), offer] as const];
      }),
    );
    return served.size > 0
      ? [{ ...header, format: { ...format, number }, fields: [...served.values()] }]
      : [];
  });
}

/** One row of the reading, once: an operation read from it, or why it is none (the engine's codes). */
export interface EngineRow {
  readonly record: number;
  /** The number the review uses; null — only of a reading stored with an unplaced record that has no line. */
  readonly row: number | null;
  readonly class: string;
  /** Null for an operation that was read. */
  readonly reason: string | null;
  readonly marks: readonly string[];
  readonly text: string | null;
  readonly date: string | null;
  readonly amount: string | null;
  readonly fee: string | null;
  readonly balance: string | null;
  readonly currency: string | null;
  readonly original: unknown;
  readonly pending: boolean;
  readonly rateDate: string | null;
}

export type EngineRowsView = "operations" | "skipped";

/** The class and reason of a record that a reading stored earlier lists as unplaced and gives no line. */
const UNPLACED = "unplaced";
const NO_FIGURES = {
  date: null,
  amount: null,
  fee: null,
  balance: null,
  currency: null,
  original: null,
  pending: false,
  rateDate: null,
} as const;

/**
 * ENG-08@engine FR 10, FR 11: every row of the reading once, in file order — the operations read, the report's lines,
 * and the unplaced records neither has, so that nothing disappears. No digest; the texts are not masked yet.
 */
export function rowsOfReading({ tables, report, unplaced }: EngineReading): EngineRow[] {
  const found = new Map<number, EngineRow>();
  for (const o of tables.flatMap((table) => table.operations))
    found.set(o.record, {
      record: o.record,
      row: o.row,
      class: "operation",
      reason: null,
      marks: o.marks,
      text: o.text,
      date: o.date,
      amount: o.amount,
      fee: o.fee,
      balance: o.balance,
      currency: o.currency,
      original: o.original ?? null,
      pending: o.pending ?? false,
      rateDate: o.rateDate ?? null,
    });
  for (const { record, row, class: kind, reason, marks, text } of report)
    if (!found.has(record))
      found.set(record, { record, row, class: kind, reason, marks, text: text ?? null, ...NO_FIGURES });
  for (const record of unplaced)
    if (!found.has(record))
      found.set(record, {
        record,
        row: null,
        class: UNPLACED,
        reason: UNPLACED,
        marks: [],
        text: null,
        ...NO_FIGURES,
      });
  return [...found.values()].sort((a, b) => a.record - b.record);
}

/** An operation that was read; a report line of class `operation` is a row that may be one and is in none. */
const isRead = (row: EngineRow) => row.reason === null;

export interface EngineRowCounts {
  readonly operations: number;
  /** The other rows by the engine's class; with `operations` they are every row once. */
  readonly skipped: readonly { readonly class: string; readonly count: number }[];
  /** Records of money or operations in no reading, as the engine lists them; counted above too. */
  readonly unplaced: number;
}

export function classCounts(reading: EngineReading): EngineRowCounts {
  const skipped = new Map<string, number>();
  let operations = 0;
  for (const row of rowsOfReading(reading))
    if (isRead(row)) operations++;
    else skipped.set(row.class, (skipped.get(row.class) ?? 0) + 1);
  return {
    operations,
    skipped: [...skipped].map(([kind, count]) => ({ class: kind, count })),
    unplaced: reading.unplaced.length,
  };
}

export interface EngineReadingView {
  readonly parseId: string;
  readonly reading: Pick<EngineReading, "status" | "open" | "skippedSheets" | "review"> & {
    readonly counts: EngineRowCounts;
    readonly tables: readonly (Table & { readonly rows: number })[];
    readonly lines: readonly EngineShownLine[];
    /** ENG-08@engine FR 4: present where the file has a sign of several accounts. */
    readonly accounts?: { readonly splitChoices: NonNullable<EngineReading["splitChoices"]> };
    readonly blocks: readonly Omit<EngineReading["blocks"][number], "name">[];
    /** Absent when memory offers nothing for an open field. */
    readonly remembered?: readonly ShownRemembered[];
  };
  /** The answers the reading used. */
  readonly answers: EngineAnswers;
  /** ENG-07@engine FR 12: what may be typed now; the computed balance itself is in no view. */
  readonly balanceEntry: NonNullable<EngineReading["balanceEntry"]> | null;
}

type ReadingContext = Pick<ReparseContext, "run" | "open" | "ports" | "householdId">;

/**
 * IMP-07@engine FR 1: the templates of the file's format. A template of an account counts only where the card number or
 * IBAN printed in the file names that account: neither the person's choice of account nor the bank's name does.
 */
async function templatesOf(ctx: ReadingContext, signature: FormatSignature, review: FileReview | undefined) {
  const { ports, householdId } = ctx;
  if (!ports.orderingTemplates) return [];
  const detected = review?.checks.detected;
  const match =
    detected?.mask && ports.candidates ? accountFor(detected, await ports.candidates(householdId)) : null;
  const named = match?.kind === "picked" && match.by === "number" ? match.accountId : null;
  return ports.orderingTemplates(householdId, signature, named);
}

/** The file's reading, opened; null as `engineReadingOf`. */
async function sealedReadingOf(ctx: ReadingContext, batchId: string, batchFileId: string) {
  const found = await ctx.run(async (tx) => {
    if (!(await tx.findBatch(batchId))) throw new BatchNotFoundError();
    if (!(await tx.files(batchId)).some((f) => f.id === batchFileId && f.fileId !== null))
      throw new BatchNotFoundError();
    if (!(await ctx.ports.newEngine?.(ctx.householdId))) return null;
    const parse = (await tx.parses(batchId, batchFileId)).find((p) => p.batchFileId === batchFileId);
    if (parse?.state !== "parsed" || !parse.rowsSealed) return null;
    return {
      parse,
      rowsSealed: parse.rowsSealed,
      review: (await tx.reviews(batchId)).find((r) => r.batchFileId === batchFileId),
      answers: await storedAnswers(tx, ctx.ports, ctx.householdId, batchFileId),
    };
  });
  if (!found) return null;
  const { parseId } = found.parse;
  const plain = await ctx.open(parsePurpose(batchFileId, parseId), found.rowsSealed);
  const { engine, remembered } = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  return engine ? { ...found, parseId, engine, remembered: remembered ?? [] } : null;
}

/** Null — the space is not on the new engine, or the file's parse has no reading of it. Nothing is written. */
export async function engineReadingOf(
  ctx: ReadingContext,
  batchId: string,
  batchFileId: string,
): Promise<EngineReadingView | null> {
  const found = await sealedReadingOf(ctx, batchId, batchFileId);
  if (!found) return null;
  const { parseId, engine } = found;
  const offers = shownRemembered(engine.open, found.remembered);
  const { fileFormat } = found.parse;
  const templates =
    fileFormat && engine.open.length > 0 ? await templatesOf(ctx, fileFormat, found.review) : [];
  const open = orderByTemplates(engine.open, engine.tables, templates);
  const rows = rowCounts(engine);
  const blocks = blocksOf(engine);
  // An answer a later parse of the file could not use stays kept, and is not told as in force.
  const { balance, ...answers } = without(found.answers, engine.rejected).answers;
  return {
    parseId,
    balanceEntry: engine.balanceEntry ?? null,
    reading: {
      // The sums of a break are the chosen reading's own; a variant's reads (below) may have taken any column.
      status: maskedAll(engine.status, READ_SUM),
      ...maskedAll({
        open: open.map((field) => ({
          ...field,
          variants: field.variants.map((v: OrderedVariant): OrderedVariant =>
            v.reads ? { ...v, reads: plainMoney(v.reads) } : v,
          ),
        })),
        // The name serves «Рахунки» alone: this view shows an account by its last 4 digits.
        ...(engine.splitChoices && { accounts: { splitChoices: engine.splitChoices } }),
        blocks: blocks.map((block) => ({
          id: block.id,
          last4: block.last4,
          sheets: block.sheets,
          currency: block.currency,
          owner: block.owner,
          records: block.records,
          marks: block.marks,
          ...(block.rows !== undefined && { rows: block.rows, example: block.example ?? null }),
        })),
        skippedSheets: engine.skippedSheets,
        review: engine.review || contradicting(found.remembered).length > 0,
        counts: classCounts(engine),
        tables: engine.tables.map((table, at) => ({
          firstRecord: table.firstRecord,
          // The card says why a column has its role (ENG-06@engine FR 7); its look and `facts` are for account memory.
          columns: table.columns.map(({ column, header, role, basis, because }) => ({
            column,
            header,
            role,
            ...(basis && { basis }),
            ...(because && { because }),
          })),
          roles: table.roles,
          rows: rows[at]!,
          operations: [],
          chronological: null,
        })),
        lines: linesOf({ ...engine, blocks }),
        ...(offers.length > 0 && { remembered: offers }),
      }),
    },
    // The typed figures go back as typed: they are the person's own, and masking would change them.
    answers: { ...maskedAll(answers), ...(balance && { balance }) },
  };
}

export interface EngineRowsPage {
  /** The parse the rows are of; null — there is no reading. */
  readonly parseId: string | null;
  readonly rows: readonly EngineRow[];
  readonly more: boolean;
}

/**
 * ENG-08@engine FR 10, FR 11: a page of the reading's rows of one view, masked as the reading is. `after` is the last
 * row of the page before and the parse it was of: another one now is 409.
 */
export async function engineRowsOf(
  ctx: ReadingContext,
  batchId: string,
  batchFileId: string,
  page: {
    readonly view: EngineRowsView;
    readonly class?: string;
    readonly limit: number;
    readonly after: { readonly parseId: string; readonly record: number } | null;
  },
): Promise<EngineRowsPage> {
  const found = await sealedReadingOf(ctx, batchId, batchFileId);
  const { after, view } = page;
  if (after && after.parseId !== found?.parseId) {
    // Another transaction than the reading's: the batch may be gone by now.
    const batch = await ctx.run((tx) => tx.findBatch(batchId));
    if (!batch) throw new BatchNotFoundError();
    throw new BatchStateErrorFor(batch.state);
  }
  if (!found) return { parseId: null, rows: [], more: false };
  const rest = rowsOfReading(found.engine).filter(
    (row) =>
      (!after || row.record > after.record) &&
      isRead(row) === (view === "operations") &&
      (page.class === undefined || row.class === page.class),
  );
  return {
    parseId: found.parseId,
    rows: maskedAll(plainMoney(rest.slice(0, page.limit)), READ_SUM),
    more: rest.length > page.limit,
  };
}
