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
