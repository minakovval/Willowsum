// ENG-08@engine FR 6: what the new engine read in one file of a batch, with the person's answers in force — as it is
// shown: no digest, and no whole account number, IBAN or card number in any text of the file.
import type { EngineAnswers, EngineReading } from "../../file-parsers/index.ts";
import { maskNumbers } from "../domain/index.ts";
import { BatchNotFoundError } from "./batches.ts";
import { without } from "./engine-answers.ts";
import { parsePurpose, storedAnswers, type SealedParse } from "./parse.ts";
import type { ReparseContext } from "./reparse.ts";

/** An id of the app: its digit groups are not a number of the person's. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A number too long for `maskNumbers` (an account without its country code) keeps its last 4 digits too. */
const masked = (text: string): string =>
  ID.test(text) ? text : (maskNumbers(text) ?? text).replace(/\d{12,}/g, (run) => `…${run.slice(-4)}`);

/** Every text of a value masked; keys (field names, record numbers) stay. */
function maskedAll<T>(value: T): T {
  if (typeof value === "string") return masked(value) as T;
  if (Array.isArray(value)) return value.map(maskedAll) as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, maskedAll(inner)])) as T;
}

export interface EngineReadingView {
  readonly parseId: string;
  readonly reading: Pick<EngineReading, "status" | "open" | "blocks" | "skippedSheets" | "review" | "tables">;
  /** The answers the reading used. */
  readonly answers: EngineAnswers;
}

/** Null — the space is not on the new engine, or the file's parse has no reading of it. Nothing is written. */
export async function engineReadingOf(
  ctx: Pick<ReparseContext, "run" | "open" | "ports" | "householdId">,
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
      answers: await storedAnswers(tx, ctx.ports, ctx.householdId, batchFileId),
    };
  });
  if (!found) return null;
  const { parseId } = found.parse;
  const plain = await ctx.open(parsePurpose(batchFileId, parseId), found.rowsSealed);
  const { engine } = JSON.parse(new TextDecoder().decode(plain)) as SealedParse;
  if (!engine) return null;
  return {
    parseId,
    reading: maskedAll({
      status: engine.status,
      open: engine.open,
      blocks: engine.blocks,
      skippedSheets: engine.skippedSheets,
      review: engine.review,
      tables: engine.tables.map(({ firstRecord, columns, roles }) => ({
        firstRecord,
        columns,
        roles,
        operations: [],
        chronological: null,
      })),
    }),
    // An answer a later parse of the file could not use stays kept, and is not told as in force.
    answers: maskedAll(without(found.answers, engine.rejected).answers),
  };
}
