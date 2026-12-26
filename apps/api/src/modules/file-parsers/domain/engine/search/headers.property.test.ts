// Wrong header words on right columns (ENG-06@engine AC 5): what is proven is the truth, anything else stays open.
// PROPERTY_RUNS raises the number of files for a heavy run.
import { describe, expect, it } from "vitest";

import { day, money, search } from "./fixtures.test-helper.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 150);

const HEADERS = [
  "Date",
  "Valuta",
  "Buchungstag",
  "Amount (-)",
  "Betrag (+)",
  "Soll",
  "Haben",
  "Debit",
  "Credit",
  "Balance",
  "Solde",
  "Kontostand",
  "Fee",
  "Gebühr",
  "Referenz",
  "IBAN",
  "Status",
  "Type",
  "Payee",
  "Description",
  "Quantity",
  "Qa",
  "",
];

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
  return { chance: (n: number) => below(n) === 0, below };
}

function file(seed: number) {
  const r = random(seed);
  const pair = r.chance(2);
  const count = 2 + r.below(12);
  const newest = r.chance(2);
  const second = r.chance(3);
  const extra = r.chance(3);
  const sparse = r.chance(4);
  let balance = 100_000;
  const rows = Array.from({ length: count }, (_, i) => {
    const value = r.chance(2) ? [100, 250, 5000][r.below(3)]! : 1 + r.below(20_000);
    const amount = pair && i < 2 ? (i === 0 ? value : -value) : r.chance(4) ? value : -value;
    balance += amount;
    const printed = sparse && r.chance(3) && i > 0 && i < count - 1 ? "" : money(balance);
    const figures = pair ? (amount < 0 ? [money(-amount), ""] : ["", money(amount)]) : [money(amount)];
    // Money beside the amount that no balance moves by, in a few rows.
    const beside = extra ? [r.chance(4) ? money(1 + r.below(900)) : ""] : [];
    const dates = second ? [day(i), day(i + 1)] : [day(i)];
    return { amount, cells: [...dates, "Shop", ...figures, printed, ...beside] };
  });
  if (newest) rows.reverse();
  const columns = rows[0]!.cells.length;
  // A header line is told by its words: at least the first cell has one.
  const headers = Array.from({ length: columns }, () => HEADERS[r.below(HEADERS.length)]!);
  if (!headers.some(Boolean)) headers[0] = "Qa";
  const first = second ? 3 : 2;
  const amount = pair ? [first, first + 1] : [first];
  return { headers, rows, amount, balance: first + amount.length };
}

/** A pair as its two columns: the headers may name its sides the other way round. */
const columnsOf = (amount: number | { out: number; in: number }) =>
  typeof amount === "number" ? [amount] : [amount.out, amount.in].sort((a, b) => a - b);

describe("property: header words assigned at random", () => {
  it("ENG-06@engine AC 5: no amount, date or direction is proven wrong under wrong headers", () => {
    let proven = 0;
    for (let seed = 1; seed <= RUNS; seed++) {
      const { headers, rows, amount, balance } = file(seed);
      const result = search([headers, ...rows.map((row) => row.cells)]);
      const at = { seed, headers };
      if (result.amount !== null) {
        proven++;
        expect({ ...at, columns: columnsOf(result.amount) }).toEqual({ ...at, columns: amount });
      }
      if (result.balance !== null) {
        expect({ ...at, balance: result.balance }).toEqual({ ...at, balance });
      }
      for (const operation of result.reading?.operations ?? []) {
        const row = rows[operation.record - 1]!;
        if (operation.amount !== null) {
          expect({ ...at, amount: operation.amount.toFixed(2) }).toEqual({
            ...at,
            amount: (row.amount / 100).toFixed(2),
          });
        }
        // With one date column its date is the only truth; with two it is never chosen by the words.
        if (operation.date !== null && result.dates?.primary?.basis !== "open") {
          const [d, m, y] = row.cells[0]!.split(".");
          expect({ ...at, date: operation.date }).toEqual({ ...at, date: `${y}-${m}-${d}` });
        }
      }
      if (result.dates?.columns.length === 2) {
        expect({ ...at, primary: result.dates.primary?.basis }).toEqual({ ...at, primary: "open" });
      }
    }
    // The property means nothing if the search proves nothing.
    expect(proven).toBeGreaterThan(RUNS / 20);
  });
});
