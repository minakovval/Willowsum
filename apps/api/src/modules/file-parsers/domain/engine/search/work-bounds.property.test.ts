// A bound of the work never changes what a file is told to say: the full result or an open question (ENG-06 FR 3).
import { describe, expect, it } from "vitest";

import { AMOUNTS, input, money, statement } from "./fixtures.test-helper.ts";
import { generate } from "./money-truth.test-helper.ts";
import { MAX_SHARED_WALKED_ROWS, newWork, prepare, searchTable } from "./search.ts";
import { readingsToShow } from "./variants.ts";

/** A fee of the account beside the amounts; `header` says how surely it is one, `code` its currency. */
const withFee = (header: string, code?: string, charged = (i: number) => i % 3 === 0) => {
  let balance = 100_000;
  return [
    ["Date", "Payee", "Amount", header, ...(code ? ["Fee currency"] : []), "Balance"],
    ...statement(AMOUNTS).map(([date, payee, amount], i) => {
      const fee = charged(i) ? 50 + i : 0;
      balance += AMOUNTS[i]! - fee;
      return [date!, payee!, amount!, fee ? money(fee) : "", ...(code ? [code] : []), money(balance)];
    }),
  ];
};

const FILES: readonly (readonly [string, string[][]])[] = [
  ["a fee", withFee("Fee")],
  ["a column that may be a fee", withFee("Card fee EUR")],
  ["a fee of an unsure currency", withFee("Fee", "EUR")],
  ["a fee no link checks", withFee("Fee", undefined, (i) => i === 0)],
  ...[...Array(24).keys()].map((seed): [string, string[][]] => [`file ${seed}`, generate(seed + 1).cells]),
];

/** Dates that read both ways and three amounts, each with a balance of its own that holds. */
const ambiguous = AMOUNTS.map((_, i) => {
  const two = (value: number) => String(value).padStart(2, "0");
  const figures = [1, 2, 3].flatMap((k) => {
    const own = AMOUNTS.map((cents, row) => cents * k - row * k * k);
    return [own[i]!, own.slice(0, i + 1).reduce((all, cents) => all + cents, k * 1_000_000)];
  });
  return [`${two(1 + (i % 12))}/${two(1 + ((i * 5) % 12))}/2026`, `Shop ${i}`, ...figures.map(money)];
});

describe("property: a bound of the work", () => {
  it.each(FILES)("ENG-06@engine edge case 11: %s is read in full or left open", (_, cells) => {
    const file = input(cells);
    const full = searchTable(file);
    const step = cells.length - 1;
    const probe = newWork();
    prepare(file, probe);
    const walked = MAX_SHARED_WALKED_ROWS - probe.walked;
    const bounds = [
      ...Array.from({ length: 14 }, (_, k) => ({ rows: k * step + 1 })),
      ...Array.from({ length: 12 }, (_, k) => ({ walked: Math.ceil((walked * (k + 1)) / 12) - 1 })),
    ];
    for (const bound of bounds) {
      const cut = searchTable(file, newWork(bound));
      if (cut.exhausted && !full.exhausted) {
        expect(cut.amount).toBeNull();
        expect(cut.reading).toBeNull();
        expect(cut.open.map((field) => field.field)).toContain("amount");
      } else {
        expect(cut).toEqual(full);
      }
    }
  });

  it("ENG-06@engine edge case 11: a variant is shown only as its whole search reads it", () => {
    const file = input(ambiguous);
    let shown = 0;
    for (let k = 1; k <= 40; k++) {
      const cut = readingsToShow(file, undefined, newWork({ rows: k * AMOUNTS.length }));
      if (cut.kind !== "fields") continue;
      for (const { answers, left } of cut.fields.flatMap((field) => field.variants)) {
        const { open } = searchTable({ ...file, answers });
        expect(left).toEqual(open.filter((field) => field.field !== "balance"));
        shown++;
      }
    }
    expect(shown).toBeGreaterThan(0);
  }, 60_000);

  it.each(FILES)("ENG-06@engine FR 3: %s reads the same with its reads held or not", (_, cells) => {
    const file = input(cells);
    expect(searchTable(file)).toEqual(searchTable(file, newWork({ kept: 0 })));
    expect(readingsToShow(file)).toEqual(readingsToShow(file, undefined, newWork({ kept: 0 })));
  });
});
