// Statements with a known truth, made by a seeded generator: no «verified» and no «mismatch» of the search may be wrong
// (ENG-07 FR 2, FR 3, FR 8). Invented data. STATUS_FILES runs a larger sample by hand.
import { describe, expect, it } from "vitest";

import { day, input, lines, money } from "../search/fixtures.test-helper.ts";
import { searchTable, type SearchResult, type TableAnswers } from "../search/search.ts";

const FILES = Number(process.env["STATUS_FILES"] ?? 250);

function random(seed: number) {
  let state = Math.imul(seed, 0x9e3779b1) >>> 0 || 1;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (from: number, to: number) => from + Math.floor(next() * (to - from + 1));
  const pick = <T>(all: readonly T[]): T => all[int(0, all.length - 1)]!;
  return { next, int, pick, chance: (share: number) => next() < share };
}

const FLAWS = [
  "none",
  "none",
  "none",
  "amount",
  "swap",
  "page-word",
  "page-among",
  "foreign",
  "partial",
] as const;
type Flaw = (typeof FLAWS)[number];

const FOREIGN = [
  "Daily closing balance",
  "Balance brought forward",
  "Card turnover debit",
  "Turnover of fees debit",
  "Available balance",
  "Bonus total debit",
  "Page total debits",
];

function file(seed: number) {
  const r = random(seed);
  let flaw: Flaw = r.pick(FLAWS);
  const n = r.int(3, 14);
  const oneSign = r.chance(0.1) ? r.pick([1, -1]) : 0;
  const cents = Array.from({ length: n }, () => {
    const size = r.chance(0.2) ? r.pick([100, 2500, 10000]) : r.int(1, 500_000);
    return size * (oneSign || (r.chance(0.3) ? 1 : -1));
  });
  const layout = r.pick(["signed", "signed", "pair", "types"] as const);
  const debt = r.chance(0.15);
  const balances = r.pick(["none", "full", "full", "sparse"] as const);
  const before = r.chance(0.2);
  const undated = r.chance(0.2);
  const newest = r.chance(0.4);
  const start = r.int(100_000, 9_000_000);
  const at = [start];
  for (const amount of cents) at.push(at.at(-1)! + (debt ? -amount : amount));
  const printed = [...cents];
  if (flaw === "amount") {
    const row = r.int(0, n - 1);
    printed[row] = printed[row]! + Math.sign(printed[row]!) * r.pick([1, 100, r.int(2, 9999)]);
  }
  let rows = printed.map((amount, i) => {
    const date = undated && i > 0 && r.chance(0.3) ? "" : day(i);
    const shown =
      balances === "none" || (balances === "sparse" && i > 0 && r.chance(0.5))
        ? ""
        : money(at[before ? i : i + 1]!);
    const figures =
      layout === "signed"
        ? [money(amount)]
        : layout === "types"
          ? [money(Math.abs(amount)), amount < 0 ? "DR" : "CR"]
          : amount < 0
            ? [money(-amount), ""]
            : ["", money(amount)];
    return [date, `Shop ${String.fromCharCode(65 + i)}`, ...figures, ...(balances === "none" ? [] : [shown])];
  });
  if (newest) rows = rows.reverse();
  const width = rows[0]!.length;

  const sum = (all: readonly number[], sign: number) =>
    all.filter((c) => Math.sign(c) === sign).reduce((a, b) => a + Math.abs(b), 0);
  const count = (sign: number) => cents.filter((c) => Math.sign(c) === sign).length;
  let [into, out] = [sum(cents, 1), sum(cents, -1)];
  if (flaw === "swap") {
    if (into === out) flaw = "none";
    else [into, out] = [out, into];
  }
  const all: [string, string][] = [
    ["Opening balance", money(at[0]!)],
    ["Closing balance", money(at[n]!)],
    ["Оборот за кредитом", money(into)],
    ["Оборот за дебетом", money(out)],
    ["Кількість за кредитом", String(count(1))],
    ["Кількість за дебетом", String(count(-1))],
  ];
  const share = r.pick([0.3, 0.6, 1]);
  let figures = all.filter((_, i) => r.chance(share) || (flaw === "swap" && (i === 2 || i === 3)));
  const half = sum(cents.slice(0, Math.ceil(n / 2)), -1);
  if (flaw === "page-word")
    figures.push([r.pick(["Page total debits", "Разом за сторінку дебет"]), money(half)]);
  if (flaw === "foreign") figures.push([r.pick(FOREIGN), money(r.int(1, 900_000))]);

  // Two currencies: each row names one, and only EUR has figures, with its code.
  const several = flaw === "partial";
  if (several) {
    const code = rows.map((_, i) => (i % 2 === 0 ? "EUR" : "CHF"));
    rows = rows.map((row, i) => [...row.slice(0, 3), code[i]!]);
    const own = rows.flatMap((_, i) => (i % 2 === 0 ? [cents[newest ? n - 1 - i : i]!] : []));
    figures = [
      ["Оборот за кредитом", `${money(sum(own, 1))} EUR`],
      ["Оборот за дебетом", `${money(sum(own, -1))} EUR`],
    ];
    if (r.chance(0.5)) figures.push(["Closing balance", money(r.int(1, 900_000))]);
  }

  const above = r.chance(0.5);
  const figureRows = figures.length > 0 ? lines(...figures.map(([l, v]) => `${l}; ${v}`)) : [];
  if (flaw === "page-among" && !several) {
    rows.splice(Math.ceil(n / 2), 0, ["", "Оборот за дебетом", money(half), ...Array(width - 3).fill("")]);
  }
  const top = above ? figureRows : [];
  const bottom = above ? [] : figureRows;
  const cells = [...top, ...rows, ...bottom];
  const around = [...top.keys(), ...bottom.map((_, i) => top.length + rows.length + i)];
  const truth = new Map<string, number>(cents.map((c, i) => [`Shop ${String.fromCharCode(65 + i)}`, c]));
  const answered = r.chance(0.7);
  return { cells, around, truth, flaw, debt, layout, balances, several, answered, width };
}

type Made = ReturnType<typeof file>;

const amountsMatch = (made: Made, result: SearchResult) =>
  result.reading!.operations.every(
    (o) =>
      o.amount !== null &&
      o.amount.times("100").equals(String(made.truth.get(made.cells[o.record]![1]!) ?? NaN)),
  );

/** What a person who knows the truth answers: the columns, then the direction. */
function run(made: Made): SearchResult | null {
  const base = input(made.cells, {
    around: made.around,
    balanceMeans: made.debt ? "debt" : "money",
  });
  if (!base.table) return null;
  const first = searchTable(base);
  if (!made.answered) return first;
  const balance = made.several || made.balances === "none" ? null : made.width - 1;
  const answers: TableAnswers = {
    table: first.table,
    roles: { amount: made.layout === "pair" ? { out: 2, in: 3 } : 2, balance },
    ...(made.several ? { currency: { kind: "by-row", rest: null } } : {}),
  };
  let best = first;
  for (const value of ["as-marked", "reversed"] as const) {
    try {
      const told = searchTable({ ...base, answers });
      best = told;
      if (told.reading && amountsMatch(made, told)) return told;
      const next = searchTable({ ...base, answers: { ...answers, direction: [{ field: "table", value }] } });
      if (next.reading && amountsMatch(made, next)) return next;
    } catch (error) {
      if (!(error instanceof Error) || !/Error$/.test(error.constructor.name)) throw error;
    }
  }
  return best;
}

describe("status of generated statements", () => {
  it(
    `ENG-07@engine, FR 3: no wrong «verified» and no wrong «mismatch» in ${FILES} statements`,
    { timeout: 3_600_000 },
    () => {
      const wrong: string[] = [];
      const seen: Record<string, number> = {};
      for (let seed = 1; seed <= FILES; seed++) {
        const made = file(seed);
        const result = run(made);
        const status = result?.status?.status ?? "none";
        seen[`${made.flaw}:${status}`] = (seen[`${made.flaw}:${status}`] ?? 0) + 1;
        const honest = made.flaw !== "amount" && made.flaw !== "swap";
        if (status === "mismatch" && honest) wrong.push(`${seed} ${made.flaw} false mismatch`);
        if (status === "verified" && (!honest || !result!.reading || !amountsMatch(made, result!))) {
          wrong.push(`${seed} ${made.flaw} false verified`);
        }
      }
      if (process.env["STATUS_FILES"]) console.log(JSON.stringify(seen), wrong.length, wrong.slice(0, 30));
      expect(wrong).toEqual([]);
      expect(seen["none:verified"]).toBeGreaterThan(FILES / 40);
      expect(seen["swap:mismatch"]).toBeGreaterThan(0);
      expect(seen["amount:mismatch"]).toBeGreaterThan(0);
    },
  );
});
