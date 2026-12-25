import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-02@PoC FR 9 (#2510). SYNTHETIC rows. */
const ROWS: readonly (readonly [string, string])[] = [
  ["10,00", "10,00"],
  ["20,00", "30,00"],
  ["5,00", "35,00"],
];
const parse = (header: string, cells: readonly string[], rules = {}) =>
  parseStatement(
    new TextEncoder().encode(
      [`Дата;Опис;${header}`, ...cells.map((c, i) => `0${i + 1}.10.2026;SAMPLE ${i};${c}`)].join("\n") + "\n",
    ),
    {},
    { rules, today: "2026-12-25", account: { currencies: ["GBP"], multiCurrency: false } },
  );
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const roles = (p: Parsed) => p.analysis.columns.map((c) => c.role.chosen.value);
const unread = (p: Parsed) => {
  expect(amounts(p)).toEqual([undefined, undefined, undefined]);
  for (const e of p.events.events) expect(e.flags).toContain("amount-unreadable");
};
const sided = ROWS.map(([side, other]) => `${side};${other}`);
const reversed = ROWS.map(([side, other]) => `${other};${side}`);

describe("IMP-02@PoC FR 9: a column whose name names no sum does not stand in for a side (#2510)", () => {
  const pairs = [
    ["Витрата", "Разом"],
    ["Витрата", "Бали"],
    ["Debit", "Total"],
    ["Debit", "Running total"],
    ["Debit", "Points"],
    ["Credit", "Total"],
    ["Надходження", "Разом"],
  ] as const;

  it.each(pairs)("IMP-02@PoC FR 9: «%s;%s» writes no sum of the unnamed column", (side, other) => {
    const p = parse(`${side};${other}`, sided);
    unread(p);
    expect(roles(p)[3]).toBe("ignore");
  });

  it.each(pairs)("IMP-02@PoC FR 9: «%s» after «%s», the columns reversed", (side, other) => {
    const p = parse(`${other};${side}`, reversed);
    unread(p);
    expect(roles(p)[2]).toBe("ignore");
  });

  it("IMP-02@PoC FR 9: «Debit;Credit;Total» with an empty «Credit» writes no total", () => {
    unread(
      parse(
        "Debit;Credit;Total",
        ROWS.map(([side, total]) => `${side};;${total}`),
      ),
    );
  });

  it("IMP-02@PoC FR 9: a pair of sides beside «Total» is read by the sides", () => {
    const p = parse("Debit;Credit;Total", ["10,00;;10,00", ";20,00;30,00", "5,00;;35,00"]);
    expect(amounts(p)).toEqual(["-10.00", "20.00", "-5.00"]);
  });

  it("IMP-02@PoC FR 9: «Amount» beside «Debit» stays the sum", () => {
    expect(amounts(parse("Debit;Amount", sided))).toEqual(["10.00", "30.00", "35.00"]);
  });

  it("IMP-02@PoC FR 9: an unnamed column with its own signs stays the sum beside a side", () => {
    const p = parse("Debit;Value", ["1,00;-10,00", "2,00;-20,00", "3,00;60,00"]);
    expect(amounts(p)).toEqual(["-10.00", "-20.00", "60.00"]);
  });

  it.each([
    ["Debit", "26001234567890", "26001234567891", "26001234567892"],
    ["Debit account", "26001234567890", "26001234567890", "26001234567890"],
    ["Credit card", "1234", "1234", "5678"],
    ["Debit card", "1234", "1234", "1234"],
    ["Available credit", "990,00", "960,00", "944,50"],
    ["Credit balance", "990,00", "960,00", "944,50"],
    ["Withdrawal fee", "1,00", "2,00", "1,00"],
    ["Credit limit", "1000,00", "1000,00", "1000,00"],
  ])("IMP-02@PoC FR 9: «%s» that holds no sums of a side leaves «Value» the sum", (header, a, b, c) => {
    const [x, y, z] = ["10,00", "30,00", "15,50"];
    const sums = ["10.00", "30.00", "15.50"];
    expect(amounts(parse(`${header};Value`, [`${a};${x}`, `${b};${y}`, `${c};${z}`]))).toEqual(sums);
    expect(amounts(parse(`Value;${header}`, [`${x};${a}`, `${y};${b}`, `${z};${c}`]))).toEqual(sums);
  });

  it("IMP-02@PoC FR 9: the side's own sums with their minus signs are no running total", () => {
    const rows = ["10,00;-10,00", "20,00;-20,00", "5,00;-5,00"];
    expect(amounts(parse("Debit;Value", rows))).toEqual(["-10.00", "-20.00", "-5.00"]);
    const back = rows.map((r) => r.split(";").reverse().join(";"));
    expect(amounts(parse("Value;Debit", back))).toEqual(["-10.00", "-20.00", "-5.00"]);
  });

  it("IMP-02@PoC FR 9: a running total printed with minus signs is no sum", () => {
    unread(parse("Debit;Total", ["10,00;-10,00", "20,00;-30,00", "5,00;-35,00"]));
  });

  it("IMP-02@PoC FR 9: an empty «Витрата» leaves the unnamed column as before", () => {
    const p = parse(
      "Витрата;Разом",
      ROWS.map(([, total]) => `;${total}`),
    );
    expect(amounts(p)).toEqual(["10.00", "30.00", "35.00"]);
  });

  it("IMP-02@PoC FR 9: «DR»/«CR» words under «Debit» leave the unnamed column the sum", () => {
    const p = parse("Debit;Value", ["DR;10,00", "CR;20,00", "DR;5,00"]);
    expect(amounts(p)).toEqual(["-10.00", "20.00", "-5.00"]);
  });

  it("IMP-02@PoC FR 9: a column the person chose as the amount is read", () => {
    const p = parse("Debit;Total", sided, { columns: [{ column: 4, role: "amount" }] });
    expect(amounts(p)).toEqual(["10.00", "30.00", "35.00"]);
  });

  it("IMP-02@PoC FR 9: the parse engine version is at least 25", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(25);
  });
});
