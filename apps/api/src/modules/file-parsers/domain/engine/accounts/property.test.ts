// Random files of several accounts with a known truth (ENG-05 FR 5, FR 9, FR 12): no operation is proven to belong to a
// wrong account and none is lost. PROPERTY_RUNS raises the number for a heavy run, PROPERTY_FROM moves its first seed.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { answerAccounts, decideAccounts, SKIP, type AccountBlock, type AccountsReading } from "./decide.ts";
import { book, HEADER, type Sheet } from "./book.fixture.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 500);
const FROM = Number(process.env.PROPERTY_FROM ?? 0);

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
type Random = ReturnType<typeof random>;

/** A run of rows of one account with its own balance: a sheet, a section or its rows of a column. */
interface Stretch {
  readonly account: number;
  readonly opening: string;
  readonly closing: string;
  readonly first: string;
  readonly last: string;
  /** The description of each row, which tells it in the result. */
  readonly rows: string[][];
}

const day = (i: number) => new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10);

function stretch(r: Random, account: number, opening: string, from: number, id: () => string): Stretch {
  const count = r.chance(4) ? 1 + r.below(4) : 7 + r.below(4);
  const amounts = r.chance(8) ? ["-5"] : ["-18.4", "-5", "-7.25", "-31", "-2.5", "-11", "-9", "-40", "12"];
  let balance = new Decimal(opening);
  const bare = r.chance(8);
  const rows = Array.from({ length: count }, (_, i) => {
    const amount = r.pick(amounts);
    balance = balance.plus(new Decimal(amount));
    return [day(from + i), id(), amount, bare || r.chance(40) ? "" : balance.toFixed()];
  });
  // Sometimes the statement ends at exactly nothing.
  if (r.chance(6)) {
    const off = balance.negated();
    balance = balance.plus(off);
    rows.push([day(from + count), id(), off.toFixed(), "0"]);
  }
  return {
    account,
    opening,
    closing: balance.toFixed(),
    first: day(from),
    last: day(from + rows.length - 1),
    rows,
  };
}

type Layout = "column" | "section" | "sheet";

function file(seed: number) {
  const r = random(seed);
  const layout = r.pick<Layout>(["column", "section", "sheet"]);
  const accounts = r.chance(5) ? 1 : 2 + r.below(2);
  const numbers = ["0012345678", "0098765432", "0055500011"];
  const codes = r.chance(4) ? ["EUR", "USD", "CHF"] : null;
  const card = r.chance(4);
  let serial = 0;
  const id = () => `op${serial++}`;
  const periods = layout === "column" ? 1 : 1 + r.below(3);
  const sameTime = r.chance(3);
  const stretches: Stretch[] = [];
  for (let a = 0; a < accounts; a++) {
    // Equal and zero openings on purpose: they must join nothing by themselves.
    let opening = r.pick(["0", "500", "500", String(1000 + r.below(9000))]);
    // Or the very figure another account ended with.
    if (stretches.length > 0 && r.chance(5)) opening = r.pick(stretches).closing;
    for (let p = 0; p < periods; p++) {
      if (periods > 1 && r.chance(8)) continue;
      const from = sameTime ? p * 30 : p * 30 + (r.chance(2) ? a * 11 : 0);
      const made = stretch(r, a, opening, from, id);
      stretches.push(made);
      opening = r.chance(6) ? "0" : made.closing;
    }
  }
  if (stretches.length === 0) stretches.push(stretch(r, 0, "500", 0, id));
  // A card column names nothing, whatever its values.
  const extra = (row: string[]) => (card ? [...row, r.pick(["**** 1111", "**** 2222"])] : row);
  const header = card ? [...HEADER, "Card number"] : [...HEADER];
  const lineOf = (a: number) =>
    r.chance(2) ? [`Account: ${numbers[a]}${codes ? ` ${codes[a]}` : ""}`] : codes ? [codes[a]!] : null;
  const shuffle = <T>(list: T[]) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = r.below(i + 1);
      [list[i], list[j]] = [list[j]!, list[i]!];
    }
    return list;
  };
  let sheets: Sheet[];
  /** Accounts that the file names, by a number or a column value. */
  if (layout === "column") {
    const values = r.chance(2) ? numbers : ["Everyday", "Savings", "Travel"];
    const rows = stretches.flatMap((s) =>
      s.rows.map(([date, text, amount, balance]) =>
        extra([date!, text!, amount!, balance!]).toSpliced(1, 0, r.chance(60) ? "" : values[s.account]!),
      ),
    );
    if (r.chance(2)) rows.sort((a, b) => a[0]!.localeCompare(b[0]!));
    sheets = [{ name: "Sheet1", rows: [header.toSpliced(1, 0, "Account"), ...rows] }];
  } else {
    const parts = stretches.map((s) => {
      const line = lineOf(s.account);
      return [...(line ? [line] : []), header, ...s.rows.map(extra)];
    });
    if (r.chance(2)) shuffle(parts);
    sheets =
      layout === "section"
        ? [{ name: "Sheet1", rows: parts.flat() }]
        : parts.map((rows, i) => ({ name: r.pick([`${2020 + i}`, `Sheet ${i}`, "May"]), rows }));
  }
  if (r.chance(6)) sheets.push({ name: "Summary", rows: [["Total"]] });
  return { layout, sheets, stretches, numbers };
}

/** Accounts whose stretches agree as one table does (ENG-05 FR 9): the file itself says they are one. */
function chance(stretches: readonly Stretch[], found: ReadonlySet<number>): boolean {
  const joined = new Set([...found].slice(0, 1));
  for (let grown = true; grown;) {
    grown = false;
    for (const a of stretches) {
      for (const b of stretches) {
        const agree = new Decimal(a.closing).equals(b.opening) && !new Decimal(a.closing).isZero();
        if (!agree || a.last > b.first || !found.has(a.account) || !found.has(b.account)) continue;
        if (joined.has(a.account) === joined.has(b.account)) continue;
        joined.add(a.account).add(b.account);
        grown = true;
      }
    }
  }
  return joined.size === found.size;
}

describe("accounts over random files", () => {
  it("never proves an operation into a wrong account and loses none", () => {
    const seen = { files: 0, proven: 0, several: 0, taken: 0, excused: 0 };
    for (let seed = FROM + 1; seed <= FROM + RUNS * 20; seed++) {
      const { layout, sheets, stretches, numbers } = file(seed);
      const r = random(seed ^ 0x5eed);
      const truth = new Map(stretches.flatMap((s) => s.rows.map((row) => [row[1]!, s.account] as const)));
      const chosen = r.chance(2) ? { id: "a", number: numbers[0]! } : { id: "a" };
      const input = book(sheets, { chosen });
      const reading = decideAccounts(input);
      const descriptionAt = (record: number) => input.cells[record]!.find((cell) => cell.startsWith("op"))!;
      const accountsOf = (block: AccountBlock) =>
        new Set(block.records.map((record) => truth.get(descriptionAt(record))!));
      const at = `seed ${seed} (${layout})`;
      // Balances may only mislead where no column tells the accounts apart.
      const excused = (read: AccountsReading) =>
        layout !== "column" && read.blocks.every((block) => chance(stretches, accountsOf(block)));

      const all = (read: AccountsReading) =>
        read.blocks.flatMap((block) => block.records.map(descriptionAt)).sort();
      expect(all(reading), at).toEqual([...truth.keys()].sort());

      // Rows whose account cell is empty are a block of their own, which no account takes by itself.
      const blank = (block: AccountBlock) =>
        layout === "column" && block.marks.includes("no-account-named") && block.owner.basis === "open";
      const pure = (read: AccountsReading) =>
        read.blocks.every((block) => blank(block) || accountsOf(block).size === 1);
      // One account takes the person's choice; a number in the file, and a proof, must be the chosen one.
      const wrongOwner = (read: AccountsReading) =>
        read.blocks.some((block) => {
          if (block.owner.value !== "a") return false;
          const found = accountsOf(block);
          if (found.size > 1) return true;
          const named = block.number ?? "";
          return "number" in chosen
            ? !found.has(0) && (block.owner.basis === "proof" || named !== "")
            : false;
        });
      const bad = (reading.split.basis === "proof" && !pure(reading)) || wrongOwner(reading);
      if (bad && excused(reading)) seen.excused++;
      else expect(bad, at).toBe(false);

      if (reading.split.basis === "open" && reading.split.alive.includes("several")) {
        const several = answerAccounts(input, reading, { field: "split", value: "several" });
        expect(all(several), at).toEqual([...truth.keys()].sort());
        if (!excused(several)) expect(pure(several), at).toBe(true);
      }
      seen.files++;
      if (reading.split.basis === "proof") seen.proven++;
      if (reading.split.value === "several") seen.several++;
      if (reading.blocks.some((block) => block.owner.value !== null && block.owner.value !== SKIP))
        seen.taken++;
    }
    console.log(seen);
    expect(seen.proven).toBeGreaterThan(seen.files / 10);
    expect(seen.several).toBeGreaterThan(seen.files / 100);
  }, 600_000);
});
