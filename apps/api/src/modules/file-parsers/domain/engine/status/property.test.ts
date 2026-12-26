// Files with a known truth and one damage at most: a «verified» status must never stand on a damaged operation.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { book, d, day, type RowSpec } from "./book.test-helper.ts";
import { decideStatus, type PreviousStatement } from "./decide.ts";

const FILES = Number(process.env.STATUS_FILES ?? 1500);

const generator = (seed: number) => () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};

type Damage = "none" | "amount" | "sign" | "unknown" | "drop" | "balance" | "swap-turnovers";
const DAMAGES: readonly Damage[] = ["none", "amount", "sign", "unknown", "drop", "balance", "swap-turnovers"];

function fileOf(seed: number) {
  const random = generator(seed);
  const int = (n: number) => Math.floor(random() * n);
  const chance = (p: number) => random() < p;
  const n = 1 + int(12);
  const debt = chance(0.25);
  const before = chance(0.3);
  const cents = () => new Decimal((chance(0.05) ? 0 : 1 + int(5000)) * (chance(0.6) ? -1 : 1)).div(100);
  const amounts = Array.from({ length: n }, cents);
  const start = new Decimal(int(100_000)).div(100);
  const balances = [start];
  for (const amount of amounts) {
    balances.push(debt ? balances.at(-1)!.minus(amount) : balances.at(-1)!.plus(amount));
  }
  const density = [0, 0.3, 1][int(3)]!;
  const rows = amounts.map((amount, i) => ({
    amount: amount as Decimal | null,
    balance: chance(density) ? balances[before ? i : i + 1]! : null,
    date: chance(0.03) ? null : day(i),
  }));
  const total = (way: 1 | -1) =>
    amounts.reduce((sum, a) => (a.times(way).gt(0) ? sum.plus(a.abs()) : sum), new Decimal("0"));
  const figures: Record<string, string> = {};
  if (chance(0.5)) figures.opening = start.toFixed();
  if (chance(0.5)) figures.closing = balances.at(-1)!.toFixed();
  if (chance(0.3)) figures.turnoverIn = total(1).toFixed();
  if (chance(0.3)) figures.turnoverOut = total(-1).toFixed();
  let previous: PreviousStatement | null = null;
  if (chance(0.3)) {
    const overlap = chance(0.4);
    previous = {
      account: null,
      currency: "EUR",
      closing: overlap ? balances[1]! : start,
      lastDate: overlap ? day(0) : day(-1),
      rows: [
        { date: day(-1), balance: chance(0.8) ? start : null },
        ...(overlap ? [{ date: day(0), balance: balances[1]! }] : []),
      ],
    };
  }

  let damage = DAMAGES[int(DAMAGES.length)]!;
  const at = int(n);
  const wrong = rows[at]!;
  const zero = amounts[at]!.isZero();
  if (damage === "amount") wrong.amount = amounts[at]!.plus(new Decimal(1 + int(300)).div(100));
  else if (damage === "sign" && !zero) wrong.amount = amounts[at]!.negated();
  else if (damage === "unknown") wrong.amount = null;
  else if (damage === "balance" && wrong.balance) wrong.balance = wrong.balance.plus(d("0.01"));
  else if (damage === "drop" && !zero && n > 1) rows.splice(at, 1);
  else if (damage === "swap-turnovers" && !total(1).equals(total(-1))) {
    if (!figures.turnoverIn || !figures.turnoverOut) damage = "none";
    else {
      [figures.turnoverIn, figures.turnoverOut] = [figures.turnoverOut, figures.turnoverIn];
    }
  } else damage = "none";

  // A row cut off at an end that no figure bounds leaves a file that is right in all it says.
  const turnovers = !!figures.turnoverIn && !!figures.turnoverOut;
  // So is a first row the previous statement already holds.
  const held = at === 0 && previous?.lastDate === day(0);
  // An undated row leaves the previous statement out.
  const usable = previous !== null && rows.every((r) => r.date !== null);
  const unseen =
    damage === "drop" &&
    (held ||
      (!turnovers &&
        ((at === 0 && before && !figures.opening && !usable) ||
          (at === n - 1 && !before && !figures.closing))));
  const spec = {
    rows: rows.map((r): RowSpec => [r.amount?.toFixed() ?? null, r.balance?.toFixed() ?? null, r.date]),
    figures,
    previous,
    balancePlace: before ? ("before" as const) : ("after" as const),
    balanceMeans: debt ? ("debt" as const) : ("money" as const),
  };
  return { spec, damage, unseen };
}

describe("status over random files", () => {
  it("ENG-07@engine, FR 2: no damaged file is verified, and no sound one is a mismatch", () => {
    const tally = { verified: 0, unverified: 0, mismatch: 0, "verified-by-person": 0 };
    const wrong: unknown[] = [];
    for (let seed = 1; seed <= FILES; seed++) {
      const { spec, damage, unseen } = fileOf(seed);
      const { status } = decideStatus(book([spec]));
      tally[status]++;
      const damaged = damage !== "none" && damage !== "swap-turnovers" && !unseen;
      // A damaged balance leaves the amounts true; it is caught only where a link or a figure meets it.
      const silent = status === "verified" && damaged && damage !== "balance";
      const falseAlarm = status === "mismatch" && damage === "none";
      const swapped = status === "verified" && damage === "swap-turnovers";
      if (silent || falseAlarm || swapped) wrong.push({ seed, damage, status });
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(tally.verified).toBeGreaterThan(FILES / 8);
    expect(tally.mismatch).toBeGreaterThan(FILES / 10);
  });
});
