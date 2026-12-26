// Random invented statements with a bank's fee and a known truth (ENG-03 FR 8): no movement and no fee is ever wrong
// without a mark, and a person who answers truly gets every movement. PROPERTY_RUNS and PROPERTY_FROM set a heavy run.
import { describe, expect, it } from "vitest";

import { day, input, money, search, uncovered } from "./fixtures.test-helper.ts";
import { SearchError, type SearchResult, type TableAnswers } from "./search.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 400);
const FROM = Number(process.env.PROPERTY_FROM ?? 1);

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

/** `included`: the amount holds the fee; `separate` and `pair`: it does not; `net`: gross, fee and net. */
const SHAPES = ["included", "separate", "net", "pair"] as const;

function file(seed: number) {
  const r = random(seed);
  const shape = r.pick(SHAPES);
  const count = 3 + r.below(r.chance(5) ? 30 : 12);
  const where = r.pick(["some", "some", "some", "first", "last", "none"] as const);
  const negativeFee = r.chance(3);
  const rows = Array.from({ length: count }, (_, i) => {
    const coming = shape === "pair" ? i === 0 || (i > 1 && r.chance(4)) : r.chance(4);
    const gross = (coming ? 1 : -1) * (r.chance(6) ? 500 : 1 + r.below(20_000));
    const charged = where === "first" ? i === 0 : where === "last" ? i === count - 1 : r.chance(3);
    let fee = where !== "none" && charged ? 1 + r.below(r.chance(6) ? 30_000 : 400) : 0;
    // Money that comes in stays money that comes in.
    if (coming && fee >= gross) fee = 0;
    const moved = gross - fee;
    // What the amount column prints: the figure before or after the fee.
    const printed = shape === "included" || shape === "net" ? moved : gross;
    return { gross, fee, moved, printed };
  });
  const blank = () => r.pick(["", "0,00"]);
  const feeCells = rows.map(({ fee }) => (fee ? money(negativeFee ? -fee : fee) : blank()));
  // A file with no fee at all has no fee column to check a net one against.
  const charged = rows.some(({ fee }) => fee > 0);
  const spoiled = shape === "net" && charged && r.chance(5) ? r.below(count) : null;
  const columns: [string, string[]][] = [["Date", rows.map((_, i) => day(i))]];
  const feeHeader = r.pick(["Fee", "Commission", "Комісія"]);
  if (shape === "net") {
    columns.push(
      ["Gross", rows.map(({ gross }) => money(gross))],
      [feeHeader, feeCells],
      ["Net", rows.map(({ moved }, i) => money(i === spoiled ? moved - 210 : moved))],
    );
  } else if (shape === "pair") {
    columns.push(
      ["Debit", rows.map(({ gross }) => (gross < 0 ? money(-gross) : ""))],
      ["Credit", rows.map(({ gross }) => (gross > 0 ? money(gross) : ""))],
      [feeHeader, feeCells],
    );
  } else {
    columns.push(["Amount", rows.map(({ printed }) => money(printed))], [feeHeader, feeCells]);
  }
  const balances = !r.chance(5);
  const seldom = r.chance(5) ? 2 + r.below(5) : 1;
  let balance = 1_000_000;
  const after = rows.map(({ moved }) => (balance += moved));
  if (balances) {
    columns.push(["Balance", after.map((value, i) => (i % seldom === 0 ? money(value) : ""))]);
  }
  const newest = r.chance(3);
  const inOrder = <T>(list: readonly T[]) => (newest ? [...list].reverse() : [...list]);
  const header = columns.map(([name]) => name);
  const body = inOrder(Array.from({ length: count }, (_, i) => columns.map(([, cells]) => cells[i]!)));
  const opening = balances && r.chance(2);
  const cells = [header, ...body];
  if (opening) {
    cells.splice(
      1,
      0,
      header.map((name) =>
        name === "Balance" ? money(1_000_000) : name === header[1] ? "Opening balance" : "",
      ),
    );
  }
  const at = (name: string) => header.indexOf(name);
  const amount =
    shape === "pair" ? { out: at("Debit"), in: at("Credit") } : at(shape === "net" ? "Net" : "Amount");
  const offset = opening ? 2 : 1;
  return {
    cells,
    shape,
    truth: new Map(
      inOrder(rows.map((row, i) => ({ ...row, spoiled: i === spoiled }))).map((row, i) => [i + offset, row]),
    ),
    roles: { amount, balance: balances ? at("Balance") : null },
    gross: shape === "net" ? at("Gross") : null,
    label: `${shape} ${where}${newest ? " newest-first" : ""}${balances ? ` every ${seldom}` : " no balance"}`,
  };
}
type File = ReturnType<typeof file>;

/** No amount and no fee of a result is wrong, but for a spoiled net cell that is marked to be looked at. */
function wrong(result: SearchResult, { truth }: File): string | null {
  for (const operation of result.reading?.operations ?? []) {
    const row = truth.get(operation.record);
    if (!row) continue;
    const looked = operation.marks.includes("fee-unchecked");
    if (row.spoiled && looked) continue;
    if (operation.fee && operation.fee.toFixed(2) !== (row.fee / 100).toFixed(2)) return "a wrong fee";
    if (operation.amount && operation.amount.toFixed(2) !== (row.moved / 100).toFixed(2)) {
      return `a wrong amount at record ${operation.record}: ${operation.amount.toFixed(2)}`;
    }
  }
  return null;
}

/** The answers of an honest person who names these columns. */
function answered(made: File, amount: File["roles"]["amount"]): string | null {
  const roles = { ...made.roles, amount };
  const table = input(made.cells).table.firstRecord;
  const unanswered = search(made.cells, { answers: { table, roles } });
  if (uncovered(unanswered).length > 0) return "no amount and no open field";
  const flaw = wrong(unanswered, made);
  if (flaw) return `under the columns ${flaw}`;
  // The amounts of a gross column stand before the fee; a net column and `included` hold it.
  const truly = made.shape === "included" || (made.shape === "net" && amount !== made.gross);
  const asks = (field: string) => unanswered.open.some((open) => open.field === field);
  const answers: TableAnswers = {
    table,
    roles,
    ...((asks("fee") || unanswered.feeIncluded !== null) && { feeIncluded: truly }),
  };
  let result = search(made.cells, { answers });
  if (result.open.some((open) => open.field === "direction")) {
    // Rows the chain does not reach are told one by one, as printed.
    const rows = (result.reading?.operations ?? []).flatMap((operation) => {
      const row = made.truth.get(operation.record);
      if (operation.amount || !row || row.gross === 0) return [];
      const value = (made.shape === "separate" || made.shape === "pair" ? row.gross : row.moved) < 0;
      return [{ field: "row", row: operation.record, value: value ? "out" : "in" } as const];
    });
    const open = result.direction!.rule?.basis !== "proof";
    result = search(made.cells, {
      answers: {
        ...answers,
        direction: open ? [{ field: "table", value: "as-marked" }] : rows,
      },
    });
  }
  const after = wrong(result, made);
  if (after) return `answered, ${after}`;
  const missing = (result.reading?.operations ?? []).find((operation) => {
    const row = made.truth.get(operation.record);
    return row && !row.spoiled && !operation.amount && row.moved !== 0;
  });
  return missing ? `answered, no amount at record ${missing.record}` : null;
}

function flaw(made: File): string | null {
  const found = search(made.cells);
  if (uncovered(found).length > 0) return "no amount and no open field";
  const first = wrong(found, made);
  if (first) return first;
  const rows = [...made.truth.values()];
  // Without a fee there is nothing to answer about it. A spoiled net column breaks the chain: the gross one is named.
  if (rows.every((row) => row.fee === 0)) return null;
  // A side of a pair with one value is no column of figures, and takes no role.
  if (made.shape === "pair" && [1, -1].some((side) => rows.filter((r) => r.gross * side > 0).length < 2))
    return null;
  const net = rows.some((row) => row.spoiled) ? null : made.roles.amount;
  try {
    return (
      (net === null ? null : answered(made, net)) ?? (made.gross === null ? null : answered(made, made.gross))
    );
  } catch (error) {
    // Columns that read no figures take no role.
    if (error instanceof SearchError && found.reading === null) return `unanswerable: ${error.message}`;
    return String(error);
  }
}

describe("property: statements with a fee", () => {
  it(
    "ENG-03@engine, FR 8: no wrong movement or fee without a mark, and true answers give true movements",
    { timeout: 600_000 },
    () => {
      const failed: string[] = [];
      let charged = 0;
      let proven = 0;
      for (let seed = FROM; seed < FROM + RUNS; seed++) {
        const made = file(seed);
        const why = flaw(made);
        if (why) failed.push(`seed ${seed} (${made.label}): ${why}`);
        if (failed.length >= 20) break;
        const found = search(made.cells);
        if ([...made.truth.values()].every((row) => row.fee === 0)) continue;
        charged++;
        if (found.feeIncluded !== null) proven++;
      }
      if (process.env.PROPERTY_RUNS) console.info(`fee proven in ${proven} of ${charged} files`);
      expect(failed).toEqual([]);
      // The property means nothing if the chain never proves the fee.
      expect(proven).toBeGreaterThan(charged * 0.1);
    },
  );
});
