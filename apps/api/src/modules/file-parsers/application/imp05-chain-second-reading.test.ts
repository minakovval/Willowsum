import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@poc FR 7 (#2378): the balance chain proves a reading of «0.500» only where it confirms fewer rows under the
 * other one. Every name, amount and date is invented.
 */
const HEAD = "Date;Description;Amount;Balance;Currency";
const parse = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(new TextEncoder().encode([HEAD, ...lines].join("\n")), {}, statement);
type Parsed = ReturnType<typeof parseStatement>;
const asked = (p: Parsed) => p.checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : []));
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);

const INTEREST = "2026-04-10;INTEREST;0.500;950;EUR";
const RENT = "2026-04-11;RENT;-500.000;450;EUR";

describe("IMP-05@poc FR 7: a chain that holds under both readings proves neither (#2378)", () => {
  it.each([
    ["oldest first", [INTEREST, RENT]],
    ["newest first", [RENT, INTEREST]],
  ])("IMP-05@poc FR 7: interest and rent, %s — both amounts are asked about", (_order, lines) => {
    const p = parse(lines);
    expect(asked(p)).toEqual([2, 3]);
    const readings = p.checks.clarifications.flatMap((c) =>
      c.kind === "amount" ? [c.readings.map((r) => r.value).sort()] : [],
    );
    expect(readings).toContainEqual(["0.50", "500"]);
  });

  // Read as thousands, the other way round and without the fee: 450 + 500 = 950.
  it.each([
    ["taken off: 950 − 499 − 1 = 450", "-499.000;1;450"],
    ["taken off and printed as the amounts", "-499.000;1.000;450"],
    ["in the amount: 950 − 500 = 450", "-500.000;1;450"],
  ])("IMP-05@poc FR 7: the other reading holds with the fee %s, in both orders", (_name, rent) => {
    const lines = ["2026-04-10;INTEREST;0.500;;950;EUR", `2026-04-11;RENT;${rent};EUR`];
    for (const order of [lines, [...lines].reverse()]) {
      const text = ["Date;Description;Amount;Fee;Balance;Currency", ...order].join("\n");
      const p = parseStatement(new TextEncoder().encode(text));
      expect(asked(p)).toEqual([2, 3]);
      // A fee that may be 1 or 1000 is not taken on the word of that chain.
      expect(p.events.events.some((e) => e.fee?.amount === "1000")).toBe(false);
    }
  });

  it("IMP-05@poc FR 7: a balance of the same mark is read the other way too", () => {
    // Rows are missing after the first one; 450 + 0,50 = 450,50, while 450 + 500 = 950 holds by chance.
    const p = parse([
      "2026-04-10;INTEREST;0.500;950;EUR",
      "2026-04-20;SHOP;-20.000;450;EUR",
      "2026-04-21;INTEREST;0.500;450.500;EUR",
    ]);
    expect(asked(p)).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 7: a proven chain of another currency proves nothing of these rows", () => {
    const p = parse([
      INTEREST,
      RENT,
      "2026-04-12;A;-13.000;987000;USD",
      "2026-04-13;B;-8.000;979000;USD",
      "2026-04-14;C;-4.000;975000;USD",
    ]);
    expect(asked(p)).toEqual([2, 3]);
  });

  it.each([
    // 1450 − 499 − 1 = 950; + 0,50 = 950,50; − 450 − 2 = 498,50.
    [
      "beside another confirmed row",
      ["0.500;;1450", "-499.000;1;950", "0.500;;950.500", "-450.000;2.000;498.500"],
    ],
    // 947 + 500 = 1447; − 500 − 2 = 945.
    ["where no row was confirmed before", ["-0.500;2.000;947", "500.000;;1447", "-500.000;2;945"]],
  ])(
    "IMP-05@poc FR 7: a row the chain confirms only once a doubtful fee is left out is asked about, %s",
    (_name, cells) => {
      const lines = cells.map((c, i) => `2026-04-1${i};X;${c};EUR`);
      const text = ["Date;Description;Amount;Fee;Balance;Currency", ...lines].join("\n");
      expect(asked(parseStatement(new TextEncoder().encode(text)))).toEqual(cells.map((_, i) => i + 2));
    },
  );

  it("IMP-05@poc FR 7: a declared opening balance that links only the reading taken leaves no question", () => {
    const p = parseStatement(
      new TextEncoder().encode(
        [
          "Opening balance;1000000",
          HEAD,
          "2026-04-10;A;-13.000;987000;EUR",
          "2026-04-11;B;-8.000;979000;EUR",
        ].join("\n"),
      ),
    );
    expect(asked(p)).toEqual([]);
    expect(amounts(p)).toEqual(["-13000", "-8000"]);
  });

  it.each([
    ["oldest first", ["2026-04-10;A;-13.000;987000;EUR", "2026-04-11;B;-8.000;979000;EUR"]],
    ["newest first", ["2026-04-11;B;-8.000;979000;EUR", "2026-04-10;A;-13.000;987000;EUR"]],
  ])("IMP-05@poc FR 7: a chain of one reading still proves it, %s", (_order, lines) => {
    const p = parse(lines);
    expect(asked(p)).toEqual([]);
    expect(amounts(p).sort()).toEqual(["-13000", "-8000"]);
  });

  it.each(["JPY", "CLP"])(
    "IMP-05@poc FR 7: «-13.000», «-8.000» in %s are thousands, in both orders",
    (code) => {
      const lines = [`2026-04-10;A;-13.000;50000;${code}`, `2026-04-11;B;-8.000;42000;${code}`];
      for (const order of [lines, [...lines].reverse()]) {
        const p = parse(order);
        expect(asked(p)).toEqual([]);
        expect(amounts(p).sort()).toEqual(["-13000", "-8000"]);
      }
    },
  );

  it("IMP-05@poc FR 7: what the chain proves of the point does not hold for the comma", () => {
    const p = parse([
      "2026-04-10;A;-13.000;987000;EUR",
      "2026-04-11;B;-8.000;979000;EUR",
      "2026-04-12;C;-5,000;100;EUR",
    ]);
    expect(asked(p)).toEqual([4]);
  });

  it("IMP-05@poc FR 7: the engine version counts the change", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(27);
  });
});
