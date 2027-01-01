// Security review of #2952: the order of the direction variants. Every file here is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { printedSignFirst, type Shown } from "../../domain/engine/index.ts";
import { readEngineFile } from "./read-engine-file.ts";

const SIZES = [346, 665, 603, 124];
/** `start` below zero: an account in the red whose balances are printed as sizes. Whole amounts only. */
const orderOf = ([out, into]: readonly [string, string], start: number) => {
  let balance = start;
  const lines = SIZES.map((size, i) => {
    balance += i % 2 === 1 ? size : -size;
    return `${13 + i}.05.2026;Shop ${i};${i % 2 === 1 ? into : out};${size}.00;${Math.abs(balance)}.00`;
  });
  const reading = readEngineFile(
    new TextEncoder().encode(["Date;Description;Type;Amount;Balance", ...lines].join("\n")),
    { uploadedOn: "2026-07-01", account: { id: "a", currency: "UAH", holds: "money" } },
    {},
    zlibUnzip,
  );
  return reading.open
    .find(({ field }) => field === "amount")!
    .variants.map(({ answers }) => answers.tables!["1"]!.direction![0]!.value);
};

describe("ENG-03@engine FR 5: marks that say a side order the variants", () => {
  it.each([
    ["-", "+"],
    ["\u2212", "+"],
    ["D", "Kt"],
    ["Dt", "C"],
    ["D", "C"],
    ["Foo", "CR"],
  ] as const)("ENG-03@engine FR 5: %s / %s against balances printed as sizes come first", (out, into) => {
    expect(orderOf([out, into], -50000)).toEqual(["as-marked", "reversed"]);
  });

  it.each([
    ["-", "+"],
    ["D", "Kt"],
  ] as const)("ENG-03@engine FR 5: %s / %s that the balances bear out keep the print first", (out, into) => {
    expect(orderOf([out, into], 50000)).toEqual(["reversed", "as-marked"]);
  });
});

describe("ENG-03@engine FR 5: only the pair that turns the printed balances changes places", () => {
  type Rows = Extract<Shown, { kind: "rows" }>;
  const variant = (value: string, balance: string, more: object = {}) =>
    ({
      answers: { table: 1, direction: [{ field: "table", value }], ...more },
      reads: [{ balance: new Decimal(balance) }],
      unreadMarks: true,
    }) as unknown as Rows["variants"][number];
  const ordered = (variants: Rows["variants"]) =>
    (printedSignFirst({ kind: "rows", variants } as unknown as Rows) as Rows).variants;
  const [turned, printed] = [variant("as-marked", "-5"), variant("reversed", "5")];

  it("ENG-03@engine FR 5: the print moves first, in a card of fields too", () => {
    expect(ordered([turned, printed])).toEqual([printed, turned]);
    const fields = { kind: "fields", fields: [{ variants: [turned, printed] }] } as unknown as Shown;
    expect(printedSignFirst(fields)).toMatchObject({ fields: [{ variants: [printed, turned] }] });
  });

  it("ENG-03@engine FR 5: a print that is first stays first", () => {
    expect(ordered([printed, turned])).toEqual([printed, turned]);
  });

  it("ENG-03@engine FR 5: other columns or equal balances move nothing", () => {
    const other = variant("reversed", "5", { dateOrder: "mdy" });
    expect(ordered([turned, other])).toEqual([turned, other]);
    const same = [variant("as-marked", "5"), variant("reversed", "5")];
    expect(ordered(same)).toEqual(same);
    expect(ordered(same)[0]).toBe(same[0]);
  });
});
