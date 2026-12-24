import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * Security review of #2370 (IMP-05@poc FR 7): what proves nothing never takes the question off a file, and what the
 * balances prove is not asked. Synthetic statements only.
 */
const parse = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), {}, statement);
type Parsed = ReturnType<typeof parseStatement>;
const asked = (p: Parsed) => p.checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : []));
const chain = (p: Parsed) => p.checks.controls.find((c) => c.kind === "balance-chain")!.status;

const HEAD = "Date;Description;Amount;Currency";
const TAILS = [
  "2026-04-16;SAMPLE CAFE;-13.300;EUR",
  "2026-04-17;SAMPLE SHOP;-8.400;EUR",
  "2026-04-18;SAMPLE HOTEL;-156.960;EUR",
];

describe("IMP-05@poc FR 7: a cell that proves nothing leaves the questions (#2318)", () => {
  it("IMP-05@poc FR 7: «0» in the other column of a debit and credit pair", () => {
    const p = parse([
      "Date;Description;Debit;Credit;Currency",
      "2026-04-16;SAMPLE CAFE;13.300;0;EUR",
      "2026-04-17;SAMPLE SHOP;0;8.400;EUR",
    ]);
    expect(asked(p)).toEqual([2, 3]);
  });

  it("IMP-05@poc FR 7: one operation of «0»", () => {
    expect(asked(parse([HEAD, ...TAILS, "2026-04-19;SAMPLE CHECK;0;EUR"]))).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 7: one amount cell that is no number", () => {
    const many = Array.from({ length: 30 }, (_, i) => `2026-04-16;SAMPLE ${i};-${i + 1}.300;EUR`);
    const p = parse([HEAD, ...many, "2026-04-19;SAMPLE HOLD;pending;EUR"]);
    expect(p.events.events[0]!.legs[0]?.amount).toBe("-1300");
    expect(asked(p)).toHaveLength(30);
  });

  it("IMP-05@poc FR 7: «-950» of another currency", () => {
    for (const code of ["JPY", "USD"])
      expect(asked(parse([HEAD, ...TAILS, `2026-04-19;SAMPLE TRIP;-950;${code}`]))).toEqual([2, 3, 4]);
  });

  const BALANCE = "Date;Description;Amount;Balance;Currency";
  const LINKED = ["2026-04-16;SAMPLE A;-13.400;28.300;EUR", "2026-04-17;SAMPLE B;-13.400;14.900;EUR"];
  it("IMP-05@poc FR 7: balances of the same form that end at «0»", () => {
    const p = parse([BALANCE, ...LINKED, "2026-04-18;SAMPLE C;-14.900;0;EUR"]);
    expect(chain(p)).toBe("verified");
    expect(asked(p)).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 7: another currency's balances of another form", () => {
    const p = parse([
      BALANCE,
      ...LINKED,
      "2026-04-16;SAMPLE J;-13.000;1234000;JPY",
      "2026-04-17;SAMPLE K;-14.000;1220000;JPY",
    ]);
    expect(asked(p)).toEqual([2, 3]);
  });

  it("IMP-05@poc FR 7: a fee is not taken either beside a «0» amount", () => {
    const p = parse([
      "Date;Description;Amount;Fee;Currency",
      "2026-04-16;SAMPLE CAFE;-13.300;0.500;EUR",
      "2026-04-17;SAMPLE CHECK;0;;EUR",
    ]);
    expect(p.events.events[0]!.fee).toBeNull();
    expect(p.events.events[0]!.flags).toContain("fee-unreadable");
  });
});

describe("IMP-05@poc FR 7: what the balances prove is read (#2318)", () => {
  const FEE = "Date;Description;Amount;Fee;Balance;Currency";
  it("IMP-05@poc FR 1, FR 7: balances of another form keep the fee, and the chain holds", () => {
    const p = parse([
      FEE,
      "2026-04-16;SAMPLE A;-13.300;1.500;986700;EUR",
      "2026-04-17;SAMPLE B;-8.400;1.500;976800;EUR",
      "2026-04-18;SAMPLE C;-8.400;;968400;EUR",
    ]);
    expect(p.events.events.map((e) => e.fee?.amount ?? null)).toEqual(["1500", "1500", null]);
    expect(p.events.events.flatMap((e) => e.flags)).toEqual([]);
    expect(chain(p)).toBe("verified");
    // The first row too: the chain proves the mark for the currency.
    expect(asked(p)).toEqual([]);
  });

  it("IMP-05@poc FR 7: balances of another form with no fee — no linked row is asked about", () => {
    const p = parse([
      "Date;Description;Amount;Balance;Currency",
      "2026-04-16;SAMPLE A;-13.300;986700;EUR",
      "2026-04-17;SAMPLE B;-8.400;978300;EUR",
      "2026-04-18;SAMPLE C;-8.400;969900;EUR",
    ]);
    expect(chain(p)).toBe("verified");
    // The first row too: the chain proves the mark for the currency.
    expect(asked(p)).toEqual([]);
  });

  it("IMP-05@poc FR 7: balances of another form that do not agree with the rows leave the fee out", () => {
    const p = parse([
      FEE,
      "2026-04-16;SAMPLE A;-13.300;1.500;986700;EUR",
      "2026-04-17;SAMPLE B;-8.400;1.500;500000;EUR",
    ]);
    expect(p.events.events.map((e) => e.fee)).toEqual([null, null]);
  });

  it("IMP-05@poc FR 7: another column that proves the decimal mark — the fee «0.500» is a half", () => {
    const p = parse([
      "Date;Description;Amount;Fee;Exchange rate;Currency",
      "2026-04-16;SAMPLE A;-13.300;0.500;1.0850;EUR",
      "2026-04-17;SAMPLE B;-8.400;0.500;1.0850;EUR",
    ]);
    expect(p.events.events.map((e) => e.fee?.amount)).toEqual(["0.500", "0.500"]);
  });

  it("IMP-05@poc FR 7: a three-decimal currency with balances of the same form is read as before", () => {
    const p = parse([
      "Date;Description;Amount;Balance;Currency",
      "2026-04-16;SAMPLE A;-1,234;598,766;TND",
      "2026-04-17;SAMPLE B;-3,343;595,423;TND",
    ]);
    expect(chain(p)).toBe("verified");
    // The first row: no link of the chain ends at it.
    expect(asked(p)).toEqual([2]);
  });

  it("IMP-05@poc FR 7: a chain that holds under both readings proves nothing — every row is asked, the first too", () => {
    const p = parse([
      "Date;Description;Amount;Balance;Currency",
      "2026-04-16;SAMPLE A;-13.300;986.700;EUR",
      "2026-04-17;SAMPLE B;-8.400;978.300;EUR",
      "2026-04-18;SAMPLE C;-8.400;969.900;EUR",
    ]);
    expect(chain(p)).toBe("verified");
    expect(asked(p)).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 7: balances of the same form do not", () => {
    const p = parse([
      FEE,
      "2026-04-16;SAMPLE A;-13.300;1.500;986.700;EUR",
      "2026-04-17;SAMPLE B;-8.400;1.500;976.800;EUR",
    ]);
    expect(p.events.events.map((e) => e.fee)).toEqual([null, null]);
  });
});

describe("IMP-05@poc FR 7: hostile sizes (#2318)", () => {
  it("IMP-05@poc FR 7: 20 000 rows and cells of 30 000 characters are read in seconds", () => {
    const rows = Array.from({ length: 19_000 }, (_, i) => `2026-04-16;S ${i};-${1 + (i % 900)}.300;EUR`);
    const long = Array.from(
      { length: 30 },
      (_, i) => `2026-04-16;S;${(i % 2 ? "9" : "1 ").repeat(15_000)};EUR`,
    );
    const start = performance.now();
    const p = parse([HEAD, ...rows, ...long]);
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(asked(p)).toHaveLength(19_000);
  });
});
