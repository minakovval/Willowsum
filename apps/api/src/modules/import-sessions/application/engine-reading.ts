// ENG-08@engine FR 6: what the new engine read in one file of a batch, with the person's answers in force — as it is
// shown: no digest, and no whole account number, IBAN or card number in any text of the file.
import { Decimal } from "@willowsum/domain-kernel";
import type { EngineAnswers, EngineReading, FormatSignature } from "../../file-parsers/index.ts";
import { accountFor, maskCells } from "../domain/index.ts";
import type { RememberedField, RememberedTable } from "./account-memory.ts";
import { BatchNotFoundError } from "./batches.ts";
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

const MONEY = new Set(["amount", "magnitude", "fee", "balance"]);
const SUM = /^-?\d{1,11}\.\d+$/;

/** Every text masked but a read's decimals with under 12 whole digits (longer may be a card's); keys stay. */
function maskedAll<T>(value: T): T {
  if (typeof value === "string") return masked(value) as T;
  if (Array.isArray(value)) return value.map(maskedAll) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [
      key,
      MONEY.has(key) && typeof inner === "string" && SUM.test(inner) ? inner : maskedAll(inner),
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
function linesOf({ open, tables, report }: EngineReading): EngineShownLine[] {
  const named = new Set<number>();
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
  readonly fields: readonly Pick<RememberedField, "field" | "answers" | "mark">[];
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
 * this time» is told also where its answer is settled inside another field's variants (AC 10: the direction).
 */
export function shownRemembered(
  open: EngineReading["open"],
  remembered: readonly RememberedTable[],
): ShownRemembered[] {
  return remembered.flatMap(({ fields, format, number, ...header }) => {
    const served = new Map(
      fields.flatMap(({ field, answers, mark }) => {
        const word = field === "state" && mark !== "format-changed" && lastWord(answers, header.table);
        const seen = open.some(
          (o) =>
            o.field === field &&
            o.table === (OF_FILE.has(field) ? null : header.table) &&
            (word === false || o.variants.some((v) => lastWord(v.answers, header.table) === word)),
        );
        const inside =
          mark === "differs-this-time" &&
          open.some((o) =>
            o.variants.some((v) => v.answers.tables?.[String(header.table)]?.[SETTLES[field]!] !== undefined),
          );
        const offer = { field, answers, mark };
        // Several words of a changed column are one mark.
        return seen || inside ? [[JSON.stringify(offer), offer] as const] : [];
      }),
    );
    return served.size > 0
      ? [{ ...header, format: { ...format, number }, fields: [...served.values()] }]
      : [];
  });
}

export interface EngineReadingView {
  readonly parseId: string;
  readonly reading: Pick<EngineReading, "status" | "open" | "skippedSheets" | "review"> & {
    readonly tables: readonly (Table & { readonly rows: number })[];
    readonly lines: readonly EngineShownLine[];
    readonly blocks: readonly Omit<EngineReading["blocks"][number], "name">[];
    /** Absent when memory offers nothing for an open field. */
    readonly remembered?: readonly ShownRemembered[];
  };
  /** The answers the reading used. */
  readonly answers: EngineAnswers;
  /** ENG-07@engine FR 12: what may be typed now; the computed balance itself is in no view. */
  readonly balanceEntry: NonNullable<EngineReading["balanceEntry"]> | null;
}

type Context = Pick<ReparseContext, "run" | "open" | "ports" | "householdId">;

/**
 * IMP-07@engine FR 1: the templates of the file's format. A template of an account counts only where the card number or
 * IBAN printed in the file names that account: neither the person's choice of account nor the bank's name does.
 */
async function templatesOf(ctx: Context, signature: FormatSignature, review: FileReview | undefined) {
  const { ports, householdId } = ctx;
  if (!ports.orderingTemplates) return [];
  const detected = review?.checks.detected;
  const match =
    detected?.mask && ports.candidates ? accountFor(detected, await ports.candidates(householdId)) : null;
  const named = match?.kind === "picked" && match.by === "number" ? match.accountId : null;
  return ports.orderingTemplates(householdId, signature, named);
}

/** Null — the space is not on the new engine, or the file's parse has no reading of it. Nothing is written. */
export async function engineReadingOf(
  ctx: Context,
  batchId: string,
  batchFileId: string,
): Promise<EngineReadingView | null> {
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
  if (!engine) return null;
  const offers = shownRemembered(engine.open, remembered ?? []);
  const { fileFormat } = found.parse;
  const templates =
    fileFormat && engine.open.length > 0 ? await templatesOf(ctx, fileFormat, found.review) : [];
  const open = orderByTemplates(engine.open, engine.tables, templates);
  const rows = rowCounts(engine);
  // An answer a later parse of the file could not use stays kept, and is not told as in force.
  const { balance, ...answers } = without(found.answers, engine.rejected).answers;
  return {
    parseId,
    balanceEntry: engine.balanceEntry ?? null,
    reading: maskedAll({
      status: engine.status,
      open: open.map((field) => ({
        ...field,
        variants: field.variants.map((v: OrderedVariant): OrderedVariant =>
          v.reads ? { ...v, reads: plainMoney(v.reads) } : v,
        ),
      })),
      // The name serves «Рахунки» alone: this view shows an account by its last 4 digits.
      blocks: engine.blocks.map((block) => ({
        id: block.id,
        last4: block.last4,
        sheets: block.sheets,
        currency: block.currency,
        owner: block.owner,
        records: block.records,
        marks: block.marks,
      })),
      skippedSheets: engine.skippedSheets,
      review: engine.review,
      tables: engine.tables.map((table, at) => ({
        firstRecord: table.firstRecord,
        columns: table.columns,
        roles: table.roles,
        rows: rows[at]!,
        operations: [],
        chronological: null,
      })),
      lines: linesOf(engine),
      ...(offers.length > 0 && { remembered: offers }),
    }),
    // The typed figures go back as typed: they are the person's own, and masking would change them.
    answers: { ...maskedAll(answers), ...(balance && { balance }) },
  };
}
