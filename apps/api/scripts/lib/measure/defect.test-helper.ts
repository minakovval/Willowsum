/**
 * For the tests of the fixed defects on the new engine (ENG-12@engine FR 15). A file is read as the product calls the
 * engine. Where it asks, every value it already claims must be right or be about an open question, and the first
 * variants that lead to the true operations are the answers: the test names every field asked on the way.
 */
import { readFileSync } from "node:fs";
import { expect } from "vitest";
import { Decimal } from "@willowsum/domain-kernel";

import { parseStatement, readEngineFile } from "../../../src/modules/file-parsers/application/index.ts";
import type { EngineAnswers, EngineReading } from "../../../src/modules/file-parsers/application/index.ts";
import { zlibUnzip } from "../../../src/modules/file-parsers/adapters/excel/unzip.ts";
import { FIELD_COVERS, merged, UNCOUNTED, type FieldName } from "./engine-next.ts";

export const UPLOADED = "2026-11-01";
/** Fields asked one after another. */
const MAX_STEPS = 8;

export type Holds = "money" | "debt" | null;

export interface Read {
  readonly reading: EngineReading;
  /** «date amount currency» of each operation, in the order of the file; «·» — not read. */
  readonly rows: readonly string[];
}

const plain = (amount: string | null): string => (amount === null ? "·" : new Decimal(amount).toFixed());

const rowsOf = ({ tables }: EngineReading): string[] =>
  tables.flatMap((t) => t.operations.map((o) => `${o.date ?? "·"} ${plain(o.amount)} ${o.currency ?? "·"}`));

export const bytesOf = (file: string): Uint8Array =>
  new Uint8Array(readFileSync(new URL(`../../../import-corpus/${file}`, import.meta.url)));

export async function reader(file: string, holds: Holds = null): Promise<(answers?: EngineAnswers) => Read> {
  const bytes = bytesOf(file);
  const old = await parseStatement(new Uint8Array(bytes), {}, { today: UPLOADED });
  const input = {
    uploadedOn: UPLOADED,
    country: old.events.country?.code ?? null,
    account: holds === null ? null : { id: "chosen", holds },
  };
  return (answers = {}) => {
    const reading = readEngineFile(bytes, input, answers, zlibUnzip);
    expect(reading.refused).toBeNull();
    expect(reading.rejected).toEqual([]);
    return { reading, rows: rowsOf(reading) };
  };
}

/** The questions of the card: whose an account is comes after it (FR 12). */
const blocking = ({ reading }: Read) => reading.open.filter((f) => f.blocks && !UNCOUNTED.has(f.field));

/** A value claimed before the answers that is not the truth's, and that no open question is about. */
function expectNoWrongClaim(start: Read, truth: readonly string[]): void {
  if (start.rows.length === 0) return;
  const asked = new Set(blocking(start).flatMap((f) => FIELD_COVERS[f.field as FieldName]));
  expect(start.rows.length === truth.length || asked.has("extra") || asked.has("missing")).toBe(true);
  start.rows.forEach((row, i) => {
    const claimed = row.split(" ");
    const real = (truth[i] ?? row).split(" ");
    (["date", "amount", "currency"] as const).forEach((property, k) => {
      const wrong = claimed[k] !== "·" && claimed[k] !== real[k];
      const about = asked.has(property) || (property === "amount" && asked.has("sign"));
      expect(wrong && !about, `${property} of row ${i + 1}: ${row} for ${truth[i]}`).toBe(false);
    });
  });
}

/**
 * The read with the true operations: at once, or after the variants of the fields it asks. `asks` — every blocking
 * field met on the way, sorted, each once.
 */
export async function expectOperations(
  file: string,
  truth: readonly string[],
  { asks = [], holds = null }: { readonly asks?: readonly FieldName[]; readonly holds?: Holds } = {},
): Promise<Read> {
  const read = await reader(file, holds);
  const start = read();
  expectNoWrongClaim(start, truth);
  const seen = new Set<string>();
  const search = (
    now: Read,
    answers: EngineAnswers,
    path: readonly string[],
    steps: number,
  ): { read: Read; path: readonly string[] } | null => {
    // A question with no variant (a sheet with no operations) leaves the others to answer.
    const next = blocking(now).find((f) => f.variants.length > 0);
    if (!next) return now.rows.join() === truth.join() ? { read: now, path } : null;
    if (steps === MAX_STEPS) return null;
    for (const variant of next.variants) {
      const given = merged(answers, variant.answers);
      const key = JSON.stringify(given);
      if (seen.has(key)) continue;
      seen.add(key);
      const found = search(read(given), given, [...path, next.field], steps + 1);
      if (found) return found;
    }
    return null;
  };
  const found = search(start, {}, [], 0);
  expect(
    found,
    `no answers read ${truth.join("; ")}; the start reads ${start.rows.join("; ")}`,
  ).not.toBeNull();
  expect([...new Set(found!.path)].sort()).toEqual([...asks].sort());
  return found!.read;
}

/** Every reading a person can reach by the variants offered, the one before any answer first. */
export function everyReading(read: (answers?: EngineAnswers) => Read): readonly Read[] {
  const seen = new Set<string>();
  const readings: Read[] = [];
  const walk = (answers: EngineAnswers, steps: number): void => {
    const now = read(answers);
    readings.push(now);
    const next = blocking(now).find((f) => f.variants.length > 0);
    if (!next || steps === MAX_STEPS) return;
    for (const variant of next.variants) {
      const given = merged(answers, variant.answers);
      const key = JSON.stringify(given);
      if (seen.has(key)) continue;
      seen.add(key);
      walk(given, steps + 1);
    }
  };
  walk({}, 0);
  return readings;
}
