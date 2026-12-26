// Random statements with a known truth about which rows moved money (ENG-07 FR 10): no row that did not is taken as one
// that did, none that did vanishes, nothing false is «verified» or «mismatch», and the true answers give the true
// operations. PROPERTY_RUNS raises the number of files for a heavy run.
import { describe, expect, it } from "vitest";

import { day, input, money } from "./fixtures.test-helper.ts";
import { searchTable, type SearchResult, type TableAnswers } from "./search.ts";
import type { StateMeaning } from "./state.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 300);
const FIRST = Number(process.env.PROPERTY_FIRST ?? 1);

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
    pick: <T>(l: readonly T[]): T => l[below(l.length)]!,
  };
}

interface Truth {
  readonly cents: number;
  readonly value: string;
  readonly meaning: StateMeaning;
}

function file(seed: number) {
  const r = random(seed);
  const form = r.pick(["signed", "signed", "pair", "type"] as const);
  const balances = r.pick(["all", "all", "sparse", "none"] as const);
  const newest = r.chance(2);
  const before = r.chance(5);
  const debt = r.chance(6);
  const ends = r.chance(2);
  // Without a header of its own a state column is one of known words only.
  const header = r.chance(5) ? "Qa" : "Status";
  // What each value other than the plain ones truly means in this file.
  const words = ["Pending", "Declined", "Cancelled", ...(header === "Status" ? ["Hold", "Zorg"] : [])];
  const others = words.filter(() => r.chance(3));
  const truths = new Map(others.map((value) => [value, r.pick(["pending", "void", "passed"] as const)]));
  if (truths.size === 0) truths.set("Pending", "pending");
  const count = 3 + r.below(r.chance(3) ? 30 : 16);
  const all = r.chance(25);
  const start = 100_000;
  let balance = start;
  const truth: Truth[] = [];
  const rows = Array.from({ length: count }, (_, i) => {
    const value = all || r.chance(5) ? r.pick([...truths.keys()]) : r.chance(12) ? "" : "Booked";
    const meaning = truths.get(value) ?? "passed";
    const cents = (r.chance(4) ? 1 : -1) * (r.chance(4) ? r.pick([500, 1200, 3000]) : 1 + r.below(20_000));
    const moved = meaning === "passed";
    const previous = balance;
    if (moved) balance += cents;
    truth.push({ cents, value, meaning });
    const show = (amount: number) => money(debt ? -amount : amount);
    let printed = show(before ? previous : balance);
    if (balances === "none") printed = "";
    else if (!moved) {
      const kind = r.pick(["empty", "repeated", "as-if"] as const);
      printed = kind === "empty" ? "" : show(kind === "as-if" && !before ? balance + cents : balance);
    } else if (balances === "sparse" && r.chance(3) && i > 0 && i < count - 1) printed = "";
    const size = money(Math.abs(cents));
    const figures =
      form === "pair"
        ? cents < 0
          ? [size, ""]
          : ["", size]
        : form === "type"
          ? [size, cents < 0 ? "Debit" : "Credit"]
          : [money(cents)];
    const date = !moved && r.chance(8) ? "" : day(Math.floor(i / 2));
    return [date, `Shop ${i % 7}`, ...figures, value, printed];
  });
  const heads = { signed: ["Amount"], pair: ["Debit", "Credit"], type: ["Amount", "Type"] }[form];
  if (newest) {
    rows.reverse();
    truth.reverse();
  }
  const head = ["Date", "Payee", ...heads, header, "Balance"];
  const line = (name: string, amount: number) =>
    head.map((_, i) => (i === 1 ? name : i === head.length - 1 ? money(debt ? -amount : amount) : ""));
  const opening = ends && balances !== "none" && !before;
  const ending = [line("Opening balance", start), line("Closing balance", balance)];
  const [first, last] = newest ? [ending[1]!, ending[0]!] : [ending[0]!, ending[1]!];
  const cells = [head, ...(opening ? [first] : []), ...rows, ...(opening ? [last] : [])];
  const at = 1 + (opening ? 1 : 0);
  return {
    cells,
    truth: new Map(truth.map((row, i) => [i + at, row])),
    meaning: debt ? ("debt" as const) : ("money" as const),
    form,
  };
}

type File = ReturnType<typeof file>;

/** What a result says that the truth forbids. */
function wrongs({ truth }: File, result: SearchResult): string[] {
  const found: string[] = [];
  const asked = new Set(result.open.flatMap((field) => (field.field === "state" ? [field.value] : [])));
  const status = result.status?.groups.map((group) => group.status) ?? [];
  if (status.includes("mismatch")) found.push("mismatch");
  if (!result.reading) return found;
  const operations = new Map(result.reading.operations.map((operation) => [operation.record, operation]));
  const voided = new Set(
    result.report.filter((row) => row.reason === "state-not-passing").map((row) => row.record),
  );
  let exact = true;
  for (const [record, { cents, value, meaning }] of truth) {
    const operation = operations.get(record);
    if (meaning !== "passed") {
      if (operation && !operation.pending) found.push(`passed silently ${record}`);
      if (!operation && !voided.has(record) && !asked.has(value)) found.push(`vanished unpassed ${record}`);
    } else {
      if (voided.has(record)) found.push(`voided a passed ${record}`);
      else if (!operation) found.push(`vanished ${record}`);
      else if (operation.pending && !asked.has(value)) found.push(`held silently ${record}`);
    }
    const right = meaning === "passed" ? operation && !operation.pending : !operation || operation.pending;
    const amount = operation?.amount;
    if (!right || (meaning === "passed" && amount && !amount.times("100").equals(String(cents))))
      exact = false;
  }
  if (status.includes("verified") && (!exact || asked.size > 0)) found.push("verified wrongly");
  return found;
}

describe("states, random statements", () => {
  it(`ENG-07@engine, FR 10: nothing is silently wrong under states in ${String(RUNS)} statements`, () => {
    const found: string[] = [];
    let read = 0;
    let answered = 0;
    for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
      const made = file(seed);
      const base = input(made.cells, { balanceMeans: made.meaning });
      const table = base.table.firstRecord;
      const run = (answers: Omit<TableAnswers, "table">) =>
        searchTable({ ...base, answers: { table, ...answers } });
      try {
        let result = searchTable(base);
        found.push(...wrongs(made, result).map((what) => `${String(seed)}: ${what}`));
        // The person names the columns where the file leaves them open, then answers every state asked.
        const filled = (column: number) => made.cells.slice(1).some((cells) => /\d/.test(cells[column]!));
        const columns = made.form !== "pair" ? 2 : !filled(3) ? 2 : !filled(2) ? 3 : { out: 2, in: 3 };
        const last = made.cells[0]!.length - 1;
        const roles = result.reading
          ? {}
          : {
              roles: { amount: columns, balance: made.cells.some((c, i) => i > 0 && c[last]) ? last : null },
            };
        if (!result.reading) result = run(roles);
        if (!result.reading) continue;
        read++;
        let told: SearchResult = result;
        const states: NonNullable<TableAnswers["states"]>[number][] = [];
        for (;;) {
          const more = told.open.flatMap((field) => {
            if (field.field !== "state") return [];
            const meaning = [...made.truth.values()].find((row) => row.value === field.value)!.meaning;
            return [{ value: field.value, meaning }];
          });
          if (more.length === 0) break;
          states.push(...more);
          told = run({ ...roles, states });
        }
        answered += states.length > 0 ? 1 : 0;
        found.push(...wrongs(made, told).map((what) => `${String(seed)} told: ${what}`));
        const operations = new Map(
          told.reading?.operations.map((operation) => [operation.record, operation]),
        );
        for (const [record, { meaning }] of made.truth) {
          const operation = operations.get(record);
          const got = !operation ? "void" : operation.pending ? "pending" : "passed";
          if (told.reading && got !== meaning)
            found.push(`${String(seed)} told: ${got} not ${meaning} ${record}`);
        }
      } catch (error) {
        found.push(`${String(seed)}: ${(error as Error).message}`);
      }
      if (found.length > 40) break;
    }
    expect(found).toEqual([]);
    expect(read).toBeGreaterThan(RUNS / 2);
    expect(answered).toBeGreaterThan(RUNS / 5);
  }, 600_000);
});
