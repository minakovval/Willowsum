// Generated statements with a known truth, for the wide check of the recognition. Synthetic only.
import { day, input, money } from "./fixtures.test-helper.ts";
import { searchTable, type SearchResult } from "./search.ts";

const CODES = ["EUR", "USD", "GBP"] as const;
const FEE_NAMES = ["Fee", "Comisión aplicada", "Overdraft fee info"] as const;

/** A small seeded generator (mulberry32): the same seed makes the same file. */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

export interface Generated {
  readonly cells: string[][];
  /** By record: what the account moved by, in cents. */
  readonly truth: ReadonlyMap<number, number>;
  /** A row inside a chain was removed or altered. */
  readonly broken: boolean;
  readonly shape: string;
}

export function generate(seed: number): Generated {
  const next = random(seed);
  const currencies = next(2) ? 1 : 2 + next(2);
  const marked = next(3) === 0;
  const fee = next(3) === 0 ? null : FEE_NAMES[next(3)]!;
  const separate = fee !== null && next(2) === 0;
  const typed = !marked && next(4) === 0;
  const newestFirst = next(2) === 0;
  // The printed ends of one balance: with them a sound file is verified, so a damaged one has something to lose.
  const ends = currencies === 1 && next(2) === 0;
  const count = 8 + next(12);
  const balances = CODES.map(() => 100_000 + next(900_000));
  const opening = balances[0]!;
  const rows = Array.from({ length: count }, (_, i) => {
    // The first rows go round the currencies, so each has its chain.
    const part = i < 3 * currencies ? i % currencies : next(currencies);
    const refund = next(5) === 0;
    const size = 1 + next(i % 4 ? 20_000 : 90_000);
    const cents = refund || next(6) === 0 ? size : -size;
    const charged = fee !== null && i % 3 === 1 ? 50 + next(500) : 0;
    const moved = cents - (separate ? charged : 0);
    balances[part]! += moved;
    const balance = balances[part]!;
    const amount = marked
      ? `${money(Math.abs(cents))} ${cents < 0 ? "DB" : "CR"}`
      : money(typed ? Math.abs(cents) : cents);
    const own = [
      day(i),
      `Shop ${String.fromCharCode(65 + next(26))}`,
      ...(typed ? [cents < 0 ? "Purchase" : "Refund"] : []),
      amount,
      ...(currencies > 1 ? [CODES[part]!] : []),
      marked && balance >= 0 ? `${money(balance)} CR` : money(balance),
      ...(fee ? [charged ? money(charged) : ""] : []),
    ];
    return { own, moved, part };
  });
  const closing = balances[0]!;
  // A row with a row of its currency before and after it: its loss or change breaks a link.
  const inner = rows.flatMap((row, i) =>
    rows.slice(0, i).some((r) => r.part === row.part) && rows.slice(i + 1).some((r) => r.part === row.part)
      ? [i]
      : [],
  );
  const damage = inner.length > 0 && next(4) === 0 ? (next(2) ? "removed" : "altered") : null;
  if (damage) {
    const at = inner[next(inner.length)]!;
    if (damage === "removed") rows.splice(at, 1);
    else {
      const column = typed ? 3 : 2;
      const printed = rows[at]!.own[column]!;
      const other = 1 + next(20_000);
      const sign = rows[at]!.moved < 0 ? -1 : 1;
      const text = marked ? `${money(other)} ${sign < 0 ? "DB" : "CR"}` : money(typed ? other : sign * other);
      if (printed !== text) {
        rows[at]!.own[column] = text;
        rows[at] = { ...rows[at]!, moved: sign * other };
      } else rows.splice(at, 1);
    }
  }
  if (newestFirst) rows.reverse();
  const header = [
    "Date",
    "Text",
    ...(typed ? ["Type"] : []),
    "Amount",
    ...(currencies > 1 ? ["Currency"] : []),
    "Balance",
    ...(fee ? [fee] : []),
  ];
  const above = ends ? [[`Opening balance ${money(opening)}`]] : [];
  const below = ends ? [[`Closing balance ${money(closing)}`]] : [];
  return {
    cells: [...above, header, ...rows.map((row) => row.own), ...below],
    truth: new Map(rows.map((row, i) => [above.length + 1 + i, row.moved])),
    broken: damage !== null,
    shape: [
      currencies,
      marked && "db",
      typed && "types",
      fee,
      separate && "separate",
      damage,
      ends && "ends",
      newestFirst && "rev",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

export interface Verdict {
  /** (a) an operation without a mark whose amount is not the true one; (b) a sound file that does not add up; (c) a
   * damaged one that is verified. */
  readonly failures: readonly string[];
  readonly status: string;
}

export function judgeFile(file: Generated): Verdict {
  const result: SearchResult = searchTable(input(file.cells, { around: [...file.cells.keys()] }));
  const status = result.status?.status ?? "asked";
  const failures: string[] = [];
  for (const operation of result.reading?.operations ?? []) {
    if (operation.amount === null || operation.marks.length > 0) continue;
    const cents = file.truth.get(operation.record);
    if (cents === undefined || operation.amount.toFixed(2) !== money(cents).replace(",", "."))
      failures.push(`a record ${operation.record}`);
  }
  if (!file.broken && status === "mismatch") failures.push("b mismatch");
  if (file.broken && status === "verified") failures.push("c verified");
  return { failures, status };
}
