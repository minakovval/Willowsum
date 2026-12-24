import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * #2391 (IMP-05@poc FR 7): a row without a card amount is read from the operation's amount — the question «13,30 чи
 * 13 300» is about that cell. Every name, amount and date is invented.
 */
const account = (code: string): StatementOptions => ({
  account: { currencies: [code], multiCurrency: false },
});
const parse = (lines: readonly string[], statement: StatementOptions = account("EUR")) =>
  parseStatement(new TextEncoder().encode(lines.join("\n") + "\n"), {}, statement);
type Parsed = ReturnType<typeof parseStatement>;
const questions = (p: Parsed) =>
  p.checks.clarifications.flatMap((c) => (c.kind === "amount" ? [[c.row, c.cell]] : []));
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount ?? null);
const HEAD = "Date;Description;Card amount;Operation amount;Operation currency";
const FILE = [
  HEAD,
  "2026-03-10;A;-13.300;-13.300;EUR",
  "2026-03-11;B;;-8.400;EUR",
  "2026-03-12;C;-156.960;-156.960;EUR",
];

describe("IMP-05@poc FR 7: the question is about the cell the amount is read from (#2391)", () => {
  it("IMP-05@poc FR 7: all three rows of the file are asked, with both readings", () => {
    const p = parse(FILE);
    expect(amounts(p)).toEqual(["-13300", "-8400", "-156960"]);
    expect(questions(p)).toEqual([
      [2, "-13.300"],
      [3, "-8.400"],
      [4, "-156.960"],
    ]);
    const second = p.checks.clarifications.find((c) => c.kind === "amount" && c.row === 3)!;
    expect(second).toMatchObject({
      readings: [
        { decimal: ",", value: "-8400" },
        { decimal: ".", value: "-8.40" },
      ],
    });
  });

  it("IMP-05@poc FR 7: the operation amount beside a filled card amount adds no question", () => {
    const p = parse([HEAD, "2026-03-10;A;-950;-13.300;EUR", "2026-03-11;B;-12;-8.400;EUR"]);
    expect(questions(p)).toEqual([]);
  });

  it("IMP-05@poc FR 7: a card amount that did not read is not replaced and not asked by the operation's cell", () => {
    const filled = Array.from({ length: 12 }, (_, i) => `2026-03-11;B${i};-${i + 1};-${i + 1};EUR`);
    const p = parse([HEAD, "2026-03-10;A;pending;-13.300;EUR", ...filled]);
    expect(amounts(p)[0]).toBeNull();
    expect(questions(p)).toEqual([]);
  });

  it("IMP-05@poc FR 7: an operation amount of «950» takes no question off a card amount", () => {
    const p = parse([HEAD, "2026-03-10;A;-13.300;-13.300;EUR", "2026-03-11;B;;-950;EUR"]);
    expect(questions(p)).toEqual([[2, "-13.300"]]);
  });

  it("IMP-05@poc FR 7: an account of no known currency — the operation's currency decides the readings", () => {
    const p = parse([HEAD, "2026-03-10;A;;-8.400;JPY", "2026-03-11;B;;-1.234;KWD"], {});
    // JPY has no decimals: one reading fits. KWD has three: both fit.
    expect(questions(p)).toEqual([[3, "-1.234"]]);
    expect(p.events.events.map((e) => e.currency)).toEqual(["JPY", "KWD"]);
  });

  it("IMP-05@poc FR 7: a row the balance chain confirms is not asked", () => {
    const p = parse([
      "Date;Description;Card amount;Operation amount;Operation currency;Balance",
      "2026-03-10;A;-1.234;-1.234;EUR;8.766",
      "2026-03-11;B;;-2.500;EUR;6.266",
      "2026-03-12;C;-1.111;-1.111;EUR;5.155",
    ]);
    expect(p.checks.controls.find((c) => c.kind === "balance-chain")!.status).toBe("verified");
    expect(questions(p).map(([row]) => row)).not.toContain(3);
  });

  it("IMP-05@poc FR 7: a debit and credit pair is asked by its own cells", () => {
    const p = parse([
      "Date;Description;Debit;Credit;Original amount;Original currency",
      "2026-03-10;A;13.300;;-950;EUR",
      "2026-03-11;B;;8.400;950;EUR",
    ]);
    expect(questions(p)).toEqual([
      [2, "13.300"],
      [3, "8.400"],
    ]);
  });
});

describe("IMP-05@poc FR 7: what an operation-read row proves (security review of #2391)", () => {
  it("IMP-05@poc FR 7: «-950» of one operation-read row settles the mark of another one, never of a card amount", () => {
    const p = parse([
      HEAD,
      "2026-03-10;A;-13.300;-13.300;EUR",
      "2026-03-11;B;;-950;EUR",
      "2026-03-12;C;;-8.400;EUR",
    ]);
    expect(questions(p)).toEqual([[2, "-13.300"]]);
  });

  it("IMP-05@poc FR 7: a debit beside an empty card amount is asked by its own cell, not by the operation's", () => {
    const p = parse([
      "Date;Description;Card amount;Debit;Credit;Original amount;Original currency",
      "2026-03-10;A;-13.300;13.300;;-13.300;EUR",
      "2026-03-11;B;;8.400;;-950;EUR",
      "2026-03-12;C;5.200;;5.200;5.200;EUR",
    ]);
    expect(amounts(p)).toEqual(["-13300", "-8400", "5200"]);
    expect(questions(p)).toContainEqual([3, "8.400"]);
  });
});
