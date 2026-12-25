// Random tables with a known truth (ENG-05 FR 2, FR 4): no amount column and no currency is proven other than the true
// one, and no row lacks an amount or a currency without a mark. PROPERTY_RUNS raises the number for a heavy run.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import type { DirectionCell } from "../direction/decide.ts";
import { decideAmounts, type AmountsInput } from "./decide.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 500);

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
  return {
    below,
    chance: (n: number) => below(n) === 0,
    pick: <T>(list: readonly T[]): T => list[below(list.length)]!,
  };
}

const CODES = ["EUR", "USD", "CHF", "CAD", "GBP", "SEK"];
const PRINTED: Readonly<Record<string, readonly string[]>> = {
  EUR: ["EUR", "euro", "€"],
  USD: ["USD", "US dollar", "$"],
  CHF: ["CHF", "Swiss franc"],
  CAD: ["CAD", "Canadian dollar", "$"],
  GBP: ["GBP", "pound sterling", "£"],
  SEK: ["SEK", "svenska kronor", "kr"],
};
const HEADERS = ["Amount", "Amount 2", "Total", "Сума", "Billing amount", "Original amount", "SUM in EUR"];

const cell = (value: Decimal | null): DirectionCell | null =>
  value && { value, sign: value.isNegative() ? "minus" : null, word: null };

function table(seed: number) {
  const r = random(seed);
  const count = r.chance(5) ? 1 + r.below(6) : 7 + r.below(14);
  const pool = r.pick([
    ["1", "2"],
    ["5", "7", "11", "13", "0.01"],
    ["10", "20", "30", "40", "50", "60", "70"],
  ]);
  const amount = () => new Decimal(r.pick(pool)).times(r.chance(4) ? 1 : -1);
  const account = r.pick(CODES);
  const second = r.pick(CODES.filter((code) => code !== account));
  // Two currencies in one column: a row of the second one was debited in it.
  const mixed = r.chance(5);
  const rowCurrency = Array.from({ length: count }, () => (mixed && r.chance(3) ? second : account));
  const holes = r.chance(4);
  const truth = Array.from({ length: count }, () => (holes && r.chance(6) ? null : amount()));
  const header = () => r.pick(HEADERS);

  const others = Array.from({ length: r.below(4) }, () => {
    const kind = r.pick(["most-equal", "most-equal", "purchase", "equal", "gaps"] as const);
    const odd = new Set([r.below(count), ...(r.chance(2) ? [r.below(count)] : [])]);
    // The row no link looks at, on purpose.
    if (r.chance(4)) {
      odd.clear();
      odd.add(0);
    }
    const cells = truth.map((value, i) => {
      if (kind === "purchase") return amount();
      if (kind === "gaps") return r.chance(3) ? null : value;
      return kind === "most-equal" && odd.has(i) ? amount() : value;
    });
    return { header: header(), cells };
  });
  const at = r.below(others.length + 1);
  // The code in the column's name or beside its numbers is the column's own, so it is true.
  const named = !mixed && r.chance(6) ? ` (${account})` : "";
  const beside = r.chance(4)
    ? rowCurrency.map((code) => (r.chance(5) ? null : r.pick(PRINTED[code]!)))
    : undefined;
  const columns = [...others];
  // A code in the true column's own name is the true one: «SUM in EUR» over francs would be a lie no reader can see.
  const own = header().replace("SUM in EUR", mixed ? "Amount" : `SUM in ${account}`);
  columns.splice(at, 0, { header: own + named, cells: truth });

  const signsOnly = r.chance(8);
  const printed = rowCurrency.map((code) => {
    if (r.chance(8)) return "";
    return signsOnly ? r.pick(["$", "kr", "¥", "£"]) : r.pick(PRINTED[code]!);
  });
  const currencies = [];
  const generic = r.below(3) > 0;
  if (generic) {
    currencies.push({ header: r.pick(["Currency", "Account currency", "Валюта"]), cells: printed });
  }
  if (r.chance(3)) {
    currencies.push({
      header: r.pick(["Original currency", "Валюта операції"]),
      cells: rowCurrency.map(() => r.pick(CODES)),
    });
  }
  // A line that contradicts the rows. A wrong line over rows that print nothing of their own is a file that lies
  // throughout: no reader can know it, so there the line is true.
  const said = [...(beside ?? []), ...(generic && !signsOnly ? printed : [])];
  const traced = rowCurrency.every((code) =>
    said.some((text) => !!text && !["$", "kr", "£", "€"].includes(text) && PRINTED[code]!.includes(text)),
  );
  const lying = r.chance(8) && !mixed && said.some((text) => text && /^[A-Z]{3}$/.test(text));
  const line = lying ? second : account;
  const lines = r.chance(3) && (!mixed || traced) ? [`Currency: ${line}`] : [];

  let balance = new Decimal("100000");
  const missing = r.chance(4);
  const balances = truth.map((value) => {
    balance = balance.plus(value ?? amount());
    return missing && r.chance(4) ? null : balance;
  });
  const day = (i: number) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  const input: AmountsInput = {
    amounts: columns.map((column, i) => ({
      header: column.header,
      cells: column.cells.map(cell),
      ...(i === at && beside ? { beside } : {}),
    })),
    currencies,
    lines,
    ...(r.chance(4) ? { rates: truth.map(() => new Decimal(r.pick(["1", "0.92", "1.1"]))) } : {}),
    ...(r.chance(8) ? {} : { balances }),
    dateColumns: r.chance(8) ? [] : [[truth.map((_, i) => day(i))]],
    chosenCurrency: r.chance(3) ? r.pick(CODES) : null,
    country: r.chance(3) ? r.pick(["US", "CA", "GB", "DE"]) : null,
  };
  return { input, truth, rowCurrency };
}

describe("amounts and currencies over random tables", () => {
  it("never proves a wrong column or currency and never leaves a gap without a mark", () => {
    const wrong: string[] = [];
    const seen = { chain: 0, equal: 0, header: 0, open: 0, currency: 0, openCurrency: 0, contradiction: 0 };
    for (let seed = 1; seed <= RUNS * 20; seed++) {
      const { input, truth, rowCurrency } = table(seed);
      const reading = decideAmounts(input);
      const { column, currency } = reading;
      if (column.because === "balance-chain") seen.chain++;
      else if (column.because === "same-in-all-rows") seen.equal++;
      else if (column.basis === "strong") seen.header++;
      else if (column.basis === "open") seen.open++;
      if (currency.basis === "proof") seen.currency++;
      else seen.openCurrency++;
      if (reading.contradiction) seen.contradiction++;
      reading.rows.forEach((row, i) => {
        const at = `seed ${seed}, row ${i}`;
        const value = truth[i]!;
        if (column.basis === "proof" && !(row.amount === null ? !value : value?.equals(row.amount)))
          wrong.push(`${at}: proven amount`);
        if (column.basis === "strong" && !row.marks.includes("column-by-header"))
          wrong.push(`${at}: silent header`);
        if (currency.basis === "proof" && row.currency !== null && row.currency !== rowCurrency[i])
          wrong.push(`${at}: proven ${row.currency}, true ${rowCurrency[i]}`);
        if ((row.amount === null || row.currency === null) && row.marks.length === 0)
          wrong.push(`${at}: gap without a mark`);
      });
      if (wrong.length > 0) break;
    }
    expect(wrong).toEqual([]);
    // Every road is walked, or the property says nothing.
    for (const [road, times] of Object.entries(seen)) expect(times, road).toBeGreaterThan(RUNS / 5);
  }, 600_000);
});
