// Random columns written in every supported notation (ENG-03 FR 2–4, FR 7): a column decided with a proof never gives
// another number than the one written. PROPERTY_RUNS raises the number of columns for a heavy run.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import {
  answerNumberQuestion,
  decideNumberColumn,
  readNumberCell,
  type ColumnInput,
  type NumberColumn,
} from "./column.ts";
import { DECIMAL_MARKS, parseNumber, valueOf, type DecimalMark } from "./parse.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 600);

/** A small seeded generator (mulberry32), so a failure repeats. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]): T => list[below(list.length)]! };
}
type Random = ReturnType<typeof random>;

const digits = (r: Random, n: number) => Array.from({ length: n }, () => r.below(10)).join("");

interface Notation {
  readonly mark: DecimalMark;
  readonly grouping: "" | "other" | "'" | "’" | " " | "\u00a0" | "\u202f" | "indian";
}

function grouped(whole: string, { mark, grouping }: Notation): string {
  if (grouping === "") return whole;
  const sign = grouping === "indian" ? "," : grouping === "other" ? (mark === "dot" ? "," : ".") : grouping;
  const size = grouping === "indian" ? 2 : 3;
  const parts = [whole.slice(-3)];
  for (let rest = whole.slice(0, -3); rest !== ""; rest = rest.slice(0, -size))
    parts.unshift(rest.slice(-size));
  return parts.join(sign);
}

const SIGNS: readonly (readonly [string, string, boolean])[] = [
  ["", "", false],
  ["", "", false],
  ["-", "", true],
  ["−", "", true],
  ["", "-", true],
  ["", "−", true],
  ["(", ")", true],
  ["+", "", false],
];

function written(r: Random, notation: Notation, decimals: number) {
  const length = r.pick([1, 1, 2, 3, 4, 4, 5, 6, 7, 9]);
  const whole = r.below(8) === 0 ? "0" : `${1 + r.below(9)}${digits(r, length - 1)}`;
  const places = r.pick([0, decimals, decimals, r.below(5)]);
  const fraction = digits(r, places);
  const [open, close, negative] = r.pick(SIGNS);
  const mark = notation.mark === "dot" ? "." : ",";
  let body = grouped(whole, notation) + (places > 0 ? mark + fraction : "");
  if (places === 0 && close === "" && r.below(10) === 0) body += `${mark}${r.pick(["-", "–"])}`;
  const value = new Decimal(places > 0 ? `${whole}.${fraction}` : whole);
  return { cell: open + body + close, value: negative ? value.negated() : value, places };
}

function column(r: Random) {
  const mark = r.pick(DECIMAL_MARKS);
  const groupings = ["", "other", "other", "'", "’", " ", "\u00a0", "\u202f"] as const;
  const notation: Notation = {
    mark,
    grouping: mark === "dot" && r.below(6) === 0 ? "indian" : r.pick(groupings),
  };
  const decimals = r.pick([0, 2, 2, 3]);
  const amounts = Array.from({ length: 1 + r.below(6) }, () => written(r, notation, decimals));
  return { mark, notation, decimals, amounts, cells: amounts.map((amount) => amount.cell) };
}

/** The evidence a file may add, all written as the column itself is. */
function evidence(r: Random, of: ReturnType<typeof column>): ColumnInput {
  // A currency without a fraction is only true of a file that prints nothing after the mark.
  const whole = of.decimals === 0 && of.amounts.every(({ places }) => places === 0);
  let sum = new Decimal("0");
  for (const { value } of of.amounts) sum = sum.plus(value);
  const [units, fraction] = sum.abs().toFixed().split(".");
  const total =
    (sum.isNegative() && !sum.isZero() ? "-" : "") +
    grouped(units!, of.notation) +
    (fraction ? (of.mark === "dot" ? "." : ",") + fraction : "");
  return {
    cells: of.cells,
    ...(r.below(2) === 0 && { totals: [{ cell: total }] }),
    ...(r.below(2) === 0 && { witnesses: [{ cells: of.cells }] }),
    ...(r.below(2) === 0 && {
      currency: { fractionDigits: of.decimals, provenByFile: of.decimals !== 0 || whole },
    }),
  };
}

const readValue = (decided: NumberColumn, cell: string) => {
  const { reading } = readNumberCell(decided, cell);
  return reading.kind === "value" ? reading.value : null;
};

describe("random columns", () => {
  it("ENG-03@engine FR 4: a proof never gives another number, and the true mark always reads it", () => {
    const tally = { columns: 0, cells: 0, proven: 0, same: 0, open: 0, wrong: 0 };
    for (let seed = 1; seed <= RUNS; seed++) {
      const r = random(seed);
      const of = column(r);
      const decided = decideNumberColumn(evidence(r, of));
      const columns = new Map([[0, decided]]);
      const where = `seed ${seed}: ${JSON.stringify(of.cells)}`;
      tally.columns++;
      tally.cells += of.cells.length;
      if (decided.rule.basis === "open") {
        expect(decided.rule.because, where).toBe("no-proof");
        tally.open++;
      } else if (decided.rule.value === "any") tally.same++;
      else {
        expect(decided.rule.value, where).toBe(of.mark);
        tally.proven++;
      }
      const right = answerNumberQuestion(columns, of.mark).get(0)!;
      const wrongMark = of.mark === "dot" ? "comma" : "dot";
      const wrong = answerNumberQuestion(columns, wrongMark).get(0)!;
      for (const { cell, value } of of.amounts) {
        const automatic = readValue(decided, cell);
        if (automatic) expect(automatic.equals(value), `${where} → ${cell}`).toBe(true);
        expect(readValue(right, cell)?.equals(value), `${where} → ${cell}`).toBe(true);
        const other = readValue(wrong, cell);
        if (other && !other.equals(value)) {
          // Only an answer to an open field can give it, never a proof.
          expect(wrong.rule.basis, where).toBe("person");
          expect(decided.rule.basis, where).toBe("open");
          tally.wrong++;
        }
        // Under the wrong mark alone a cell is the same number, another of an ambiguous pair, or nothing.
        const parsed = parseNumber(cell, () => false)!;
        const forced = valueOf(parsed, wrongMark);
        if (forced && !forced.equals(value))
          expect(valueOf(parsed, of.mark)?.equals(value), where).toBe(true);
      }
    }
    if (RUNS > 600) console.log(JSON.stringify(tally));
    expect(tally.proven).toBeGreaterThan(0);
    expect(tally.open).toBeGreaterThan(0);
  }, 600_000); // A heavy run takes minutes.

  it("ENG-03@engine FR 7: whatever the text, a value keeps the digits of the cell", () => {
    const alphabet = [..."0123456789012345678901234567890..,,''’  \u00a0\u202f()-+−–—%/:a€"];
    let readable = 0;
    for (let seed = 1; seed <= RUNS * 10; seed++) {
      const r = random(seed);
      const cell = Array.from({ length: 1 + r.below(14) }, () => r.pick(alphabet)).join("");
      const parsed = parseNumber(cell, (text) => text === "€" || text === "a");
      for (const mark of DECIMAL_MARKS) {
        const value = parsed && valueOf(parsed, mark);
        if (!value) continue;
        readable++;
        const written = new Decimal(cell.replace(/[^0-9]/g, ""));
        const scales = Array.from({ length: 19 }, (_, scale) => new Decimal("10").pow(-scale));
        expect(
          scales.some((scale) => written.times(scale).equals(value.abs())),
          JSON.stringify(cell),
        ).toBe(true);
      }
    }
    expect(readable).toBeGreaterThan(0);
  }, 600_000);

  it("ENG-03@engine FR 7: a column of 100 000 records is decided in linear time", () => {
    const cells = Array.from(
      { length: 100_000 },
      (_, i) => `${1 + (i % 9)}.${String(i % 1000).padStart(3, "0")}`,
    );
    const hostile = `${"1 ".repeat(31)}x`;
    const started = performance.now();
    const decided = decideNumberColumn({ cells: [...cells, hostile], totals: [{ cell: "1,00" }] });
    expect(decided.rule.basis).toBe("open");
    expect(performance.now() - started).toBeLessThan(20_000);
  }, 60_000);
});
