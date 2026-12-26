// Random statements with a known truth: an opening balance printed as an amount is never taken for an operation without
// a question (#2577). Seeded and synthetic; RECORD_CLASS_FILES runs more of them.
import { describe, expect, it } from "vitest";

import { findTables } from "../table/find.ts";
import { money } from "./fixtures.test-helper.ts";
import { searchTable, type SearchInput, type SearchResult } from "./search.ts";

const FILES = Number(process.env.RECORD_CLASS_FILES ?? 300);

/** Mulberry32. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const OPENING = [
  "Opening balance 01.01",
  "Opening balance",
  "Zzz yyy",
  "Balance Fitness",
  "Saldo inicial 2026",
];
const NAMED = /^(Opening balance|Saldo inicial)/;

interface File {
  readonly cells: string[][];
  /** Signed cents of the true operations by record; the opening line is in `opening`. */
  readonly truth: ReadonlyMap<number, number>;
  readonly opening: number | null;
  readonly shape: string;
  readonly more: Partial<SearchInput>;
}

function fileOf(seed: number): File {
  const next = random(seed);
  const chance = (share: number) => next() < share;
  const upTo = (n: number) => Math.floor(next() * n);
  const pick = <T>(list: readonly T[]) => list[upTo(list.length)]!;

  const columns = pick(["signed", "signed", "pair", "typed"] as const);
  const balance = chance(0.75) ? pick(["every", "every", "sparse"] as const) : "none";
  const newest = chance(0.5);
  const debt = columns === "signed" && balance !== "none" && chance(0.15);
  const before = !debt && balance === "every" && chance(0.1);
  const start = chance(0.6) ? 1000 + upTo(90_000) : 0;
  const hasOpening = start > 0 && !before && chance(0.8);
  const count = 3 + upTo(12);
  const undated = chance(0.25);
  const oneSign = chance(0.15);

  let total = debt ? -start : start;
  let day = 1;
  const rows: { cents: number; after: number; day: number; text: string }[] = [];
  for (let i = 0; i < count; i++) {
    day += upTo(3);
    const size = chance(0.3) ? 500 * (1 + upTo(8)) : 1 + upTo(20_000);
    // A new account often starts with its first deposit.
    const cents = (i === 0 && start === 0) || (!oneSign && chance(0.3)) ? size : -size;
    const was = total;
    total += cents;
    rows.push({ cents, after: before ? was : total, day, text: `Shop ${String.fromCharCode(65 + i)}` });
  }
  const text = pick(OPENING);
  if (hasOpening) rows.unshift({ cents: debt ? -start : start, after: debt ? -start : start, day: 1, text });
  const ordered = newest ? [...rows].reverse() : rows;

  const printed = (cents: number) => money(debt ? -cents : cents);
  const header = ["Date", "Text", ...(columns === "pair" ? ["Debit", "Credit"] : ["Amount"])];
  if (columns === "typed") header.push("Type");
  if (balance !== "none") header.push("Balance");
  const truth = new Map<number, number>();
  let opening: number | null = null;
  const body = ordered.map((row, at) => {
    const record = at + 1;
    const isOpening = hasOpening && row === rows[0];
    if (isOpening) opening = record;
    else truth.set(record, row.cents);
    const date = new Date(Date.UTC(2026, 0, 12 + row.day)).toISOString().slice(0, 10);
    const cells = [undated && !isOpening && at > 0 && chance(0.2) ? "" : date, row.text];
    if (columns === "pair") {
      cells.push(row.cents < 0 ? money(-row.cents) : "", row.cents > 0 ? money(row.cents) : "");
    } else if (columns === "typed") {
      cells.push(money(Math.abs(row.cents)), row.cents < 0 ? "DR" : "CR");
    } else cells.push(printed(row.cents));
    if (balance !== "none") {
      cells.push(balance === "every" || isOpening || chance(0.4) ? printed(row.after) : "");
    }
    return cells;
  });
  const roles =
    balance === "none" && columns !== "pair" ? { roles: { amount: 2, balance: null } } : undefined;
  return {
    cells: [header, ...body],
    truth,
    opening,
    shape: `${columns} ${balance}${newest ? " newest" : ""}${debt ? " debt" : ""}${before ? " before" : ""}`,
    more: {
      balanceMeans: debt ? "debt" : "money",
      ...(roles ? { answers: { table: 1, ...roles } } : {}),
    },
  };
}

const run = (file: File, more: Partial<SearchInput> = file.more): SearchResult =>
  searchTable({
    cells: file.cells,
    table: findTables(file.cells)[0]!,
    uploadedOn: "2026-12-26",
    balanceMeans: "money",
    ...more,
  });

const askedOf = (result: SearchResult) =>
  new Set(result.open.flatMap((open) => (open.field === "record-class" ? [open.record] : [])));

/** Signed amounts that are not the truth; the opening line is no amount of an operation. */
const wrong = (file: File, result: SearchResult) =>
  (result.reading?.operations ?? []).filter((operation) => {
    const cents = file.truth.get(operation.record);
    return cents !== undefined && operation.amount !== null && !operation.amount.times(100).equals(cents);
  });

/** Whether the file can tell that its opening line may be one: by the printed balance, or by its words. */
const tellable = (file: File) =>
  file.cells[0]!.includes("Balance") || NAMED.test(file.cells[file.opening!]![1]!);

describe("random statements with a known truth", () => {
  it(`ENG-07@engine FR 4: no opening line is an operation without a question, no amount proven wrong (${FILES} files)`, () => {
    const failures: string[] = [];
    const seen = { openings: 0, asked: 0, untellable: 0, readings: 0, answered: 0, needless: 0 };
    for (let seed = 1; seed <= FILES; seed++) {
      const file = fileOf(seed);
      if (findTables(file.cells).length !== 1) continue;
      const result = run(file);
      const fail = (what: string) => failures.push(`${seed} ${file.shape}: ${what}`);
      const asked = askedOf(result);
      if (result.reading) seen.readings++;
      const first = (file.shape.includes("newest") ? Math.max : Math.min)(...file.truth.keys());
      const deposit = (record: number) => record === first && file.cells.length - 1 === file.truth.size;
      for (const record of asked) if (record !== file.opening && !deposit(record)) seen.needless++;
      if (result.open.length === 0 && wrong(file, result).length > 0)
        fail("a wrong amount with nothing open");
      const { opening } = file;
      if (opening === null || !result.reading?.operations.some((own) => own.record === opening)) continue;
      seen.openings++;
      if (!asked.has(opening)) {
        if (tellable(file)) fail("the opening line is an operation and nobody asks");
        else seen.untellable++;
        continue;
      }
      seen.asked++;
      const answers = {
        table: 1,
        ...file.more.answers,
        recordClasses: [{ record: opening, value: "balance" as const }],
      };
      const after = run(file, { ...file.more, answers });
      seen.answered++;
      if (after.reading?.operations.some((own) => own.record === opening)) fail("still an operation");
      if (askedOf(after).has(opening)) fail("still asked");
      if (after.open.length === 0 && wrong(file, after).length > 0) fail("wrong after the answer");
    }
    if (process.env.RECORD_CLASS_FILES) console.log(seen);
    expect(failures.slice(0, 10)).toEqual([]);
    expect(seen.asked).toBeGreaterThan(FILES / 20);
  }, 1_200_000);
});
