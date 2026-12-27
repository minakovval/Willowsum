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

/** Words that only look like «booked»: they may mean anything. */
const LOOKALIKES = ["Booked?", "-Booked", "(Booked)", "Booked*", "Completed?"];

/**
 * `odd`: punctuated words, another plain word under an unknown header, states printed on rows of their own, payments
 * without an amount, a shop named like a total.
 */
function file(seed: number, odd = false) {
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
  if (odd && header === "Status" && r.chance(2)) others.push(r.pick(LOOKALIKES));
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
  const at = heads.length + 2;
  // The plain word of an unknown column is not of the dictionaries: the few known words alone tell the column.
  if (odd && header === "Qa" && listOfStates(rows.map((row) => row[at]!))) {
    rows.forEach((row, i) => {
      if (row[at] !== "Booked") return;
      row[at] = "Expired";
      truth[i] = { ...truth[i]!, value: "Expired" };
    });
  }
  // Some states move to a row of their own, all of the file on the same side of their operation. A row without a
  // date keeps its own: it is an operation only by the state it prints itself. Two shapes the table finder reads in
  // its own way are not made: a state no list knows, printed once above everything, and a row above a first row
  // without a date.
  const above = r.chance(2);
  const body: { cells: string[]; truth: Truth | null }[] = rows.flatMap((row, i) => {
    const said = row[at]!;
    const own = { cells: row, truth: truth[i]! };
    const finder =
      (i < 2 && rows[0]![0] === "") ||
      (above &&
        i === 0 &&
        (said === "Zorg" || said === "Hold") &&
        rows.filter((own) => own[at] === said).length === 1);
    if (
      finder ||
      !odd ||
      row[0] === "" ||
      said === "" ||
      said === "Booked" ||
      said === "Expired" ||
      !r.chance(3)
    )
      return [own];
    const stray = row.map((_, column) => (column === at ? said : ""));
    if (r.chance(3)) stray[0] = row[0]!;
    else if (r.chance(2)) stray[1] = "Note";
    const note = { cells: stray, truth: null };
    const bare = { ...own, cells: row.map((cell, column) => (column === at ? "" : cell)) };
    return above ? [note, bare] : [bare, note];
  });
  if (odd) {
    const extra = random(seed + 1_000_003);
    if (extra.chance(3))
      for (const { cells, truth } of body) if (truth && cells[1] === "Shop 3") cells[1] = "TOTAL";
    if (extra.chance(3)) {
      // A payment that never got an amount keeps its state to itself.
      const place = 1 + extra.below(body.length);
      const attempt = body[0]!.cells.map(() => "");
      attempt[0] = body[place - 1]!.cells[0]! || day(1);
      attempt[1] = "Netflix";
      attempt[at] = extra.pick([...truths.keys()]);
      // Under an unknown header with a word of no list it must leave the column a list of states.
      const values = [...body.map(({ cells }) => cells[at]!), attempt[at]];
      if (!values.includes("Expired") || listOfStates(values))
        body.splice(place, 0, { cells: attempt, truth: null });
    }
  }
  const head = ["Date", "Payee", ...heads, header, "Balance"];
  const line = (name: string, amount: number) =>
    head.map((_, i) => (i === 1 ? name : i === head.length - 1 ? money(debt ? -amount : amount) : ""));
  const opening = ends && balances !== "none" && !before;
  const ending = [line("Opening balance", start), line("Closing balance", balance)];
  const [first, last] = newest ? [ending[1]!, ending[0]!] : [ending[0]!, ending[1]!];
  const data = body.map((row) => row.cells);
  const cells = [head, ...(opening ? [first] : []), ...data, ...(opening ? [last] : [])];
  const top = 1 + (opening ? 1 : 0);
  return {
    cells,
    truth: new Map(body.flatMap((row, i) => (row.truth ? [[i + top, row.truth] as const] : []))),
    meaning: debt ? ("debt" as const) : ("money" as const),
    form,
  };
}

type File = ReturnType<typeof file>;

/** Short values, few, repeating in most rows, one of them a known word of a state not passed. */
function listOfStates(values: readonly string[]): boolean {
  const counts = new Map<string, number>();
  for (const value of values) if (value !== "") counts.set(value, (counts.get(value) ?? 0) + 1);
  const filled = [...counts.values()].reduce((all, count) => all + count, 0);
  const repeated = [...counts.values()].reduce((all, count) => all + (count > 1 ? count : 0), 0);
  const known = ["Pending", "Declined", "Cancelled"].some((word) => counts.has(word));
  return counts.size <= 6 && repeated * 2 > filled && known;
}

/** The rows marked for the person, in the reading or in the report. */
const unplaced = (result: SearchResult): Set<number> =>
  new Set(
    [...(result.reading?.operations ?? []), ...result.report].flatMap(({ record, marks }) =>
      marks.includes("state-unplaced") ? [record] : [],
    ),
  );

/** Those and a shop named like a total that no sum proves: the report shows it unread. */
const looked = (result: SearchResult): Set<number> =>
  new Set([
    ...unplaced(result),
    ...result.report.flatMap(({ record, reason }) => (reason === "total-does-not-match" ? [record] : [])),
  ]);

/** What a result says that the truth forbids. */
function wrongs({ truth }: File, result: SearchResult): string[] {
  const found: string[] = [];
  const asked = new Set(result.open.flatMap((field) => (field.field === "state" ? [field.value] : [])));
  const status = result.status?.groups.map((group) => group.status) ?? [];
  // A row marked may have been given the state of its neighbour: it asks to be looked at, so it is not silent.
  const marked = looked(result);
  if (result.reading && unplaced(result).size > 0 && !result.money?.review)
    found.push("marked without review");
  if (status.includes("mismatch") && marked.size === 0) found.push("mismatch");
  if (!result.reading) return found;
  const operations = new Map(result.reading.operations.map((operation) => [operation.record, operation]));
  const voided = new Set(
    result.report.filter((row) => row.reason === "state-not-passing").map((row) => row.record),
  );
  let exact = true;
  for (const [record, { cents, value, meaning }] of truth) {
    const operation = operations.get(record);
    // A marked row is to be looked at, so it may be read either way; «verified» must still be true of it.
    const told = marked.has(record) ? [] : found;
    if (meaning !== "passed") {
      if (operation && !operation.pending) told.push(`passed silently ${record}`);
      if (!operation && !voided.has(record) && !asked.has(value)) told.push(`vanished unpassed ${record}`);
    } else {
      if (voided.has(record)) told.push(`voided a passed ${record}`);
      else if (!operation) told.push(`vanished ${record}`);
      else if (operation.pending && !asked.has(value)) told.push(`held silently ${record}`);
    }
    const right = meaning === "passed" ? operation && !operation.pending : !operation || operation.pending;
    const amount = operation?.amount;
    if (!right || (meaning === "passed" && amount && !amount.times("100").equals(String(cents))))
      exact = false;
  }
  if (status.includes("verified") && (!exact || asked.size > 0)) found.push("verified wrongly");
  return found;
}

function hold(odd: boolean): void {
  const found: string[] = [];
  let read = 0;
  let answered = 0;
  for (let seed = FIRST; seed < FIRST + RUNS; seed++) {
    const made = file(seed, odd);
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
          // Two rows of a state on one row are one value: no truth of its own, its rows are marked.
          const meaning =
            [...made.truth.values()].find((row) => row.value === field.value)?.meaning ?? "passed";
          return [{ value: field.value, meaning }];
        });
        if (more.length === 0) break;
        states.push(...more);
        told = run({ ...roles, states });
      }
      answered += states.length > 0 ? 1 : 0;
      found.push(...wrongs(made, told).map((what) => `${String(seed)} told: ${what}`));
      const operations = new Map(told.reading?.operations.map((operation) => [operation.record, operation]));
      for (const [record, { meaning }] of made.truth) {
        const operation = operations.get(record);
        const got = !operation ? "void" : operation.pending ? "pending" : "passed";
        if (told.reading && got !== meaning && !looked(told).has(record))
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
}

describe("states, random statements", () => {
  it(`ENG-07@engine, FR 10: nothing is silently wrong under states in ${String(RUNS)} statements`, () => {
    hold(false);
  }, 600_000);

  it(`ENG-07@engine, FR 10: nor with rows of a state, odd words and unknown headers, ${String(RUNS)} statements`, () => {
    hold(true);
  }, 600_000);

  it(`ENG-07@engine, FR 8: a currency without an open state keeps its difference, ${String(RUNS)} statements`, () => {
    const found: string[] = [];
    for (let seed = FIRST; seed < FIRST + RUNS && found.length <= 40; seed++) {
      const r = random(seed);
      const balance: Record<string, number> = { EUR: 100_000, CHF: 500_000 };
      const open = r.pick(["EUR", "CHF"]);
      const other = open === "EUR" ? "CHF" : "EUR";
      const off = r.pick([0, 700, -1300]);
      const broken = r.pick(["EUR", "CHF"]);
      const rows = Array.from({ length: 8 + r.below(20) }, (_, i) => {
        const code = i % 2 === 0 ? "EUR" : "CHF";
        const cents = (r.chance(4) ? 1 : -1) * (1 + r.below(20_000));
        balance[code]! += cents;
        return [day(i), `Shop ${String(i % 7)}`, money(cents), code, "Booked", money(balance[code]!)];
      });
      rows.push([day(rows.length), "Shop", "-30,00", open, "Zorg", ""]);
      const cells = [
        ["Date", "Payee", "Amount", "Currency", "Status", "Balance"],
        ...rows,
        ["", "Closing balance", "", broken, "", money(balance[broken]! + off)],
      ];
      const base = input(cells);
      const result = searchTable({
        ...base,
        answers: {
          table: base.table.firstRecord,
          roles: { amount: 2, balance: 5 },
          direction: [{ field: "table", value: "as-marked" }],
          currency: { kind: "by-row", rest: null },
        },
      });
      const named = (result.status?.groups ?? []).flatMap((group) =>
        group.status === "mismatch" ? [group.currency] : [],
      );
      const due = off !== 0 && broken === other ? [other] : [];
      if (named.join() !== due.join()) found.push(`${String(seed)}: ${named.join()} not ${due.join()}`);
    }
    expect(found).toEqual([]);
  }, 600_000);
});
