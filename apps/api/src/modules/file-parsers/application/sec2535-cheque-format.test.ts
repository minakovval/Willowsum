import { describe, expect, it } from "vitest";
import { documentNumbers } from "../domain/column-guards.ts";
import { parseStatement } from "./parse-statement.ts";

/** Security review of #2535: IMP-02@PoC FR 9 (#2472), IMP-05@PoC FR 7 (#2471). SYNTHETIC rows. */
type Rules = NonNullable<Parameters<typeof parseStatement>[2]>["rules"];
const parse = (lines: readonly string[], currency: string, rules: Rules = {}) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { rules, today: "2026-12-22", account: { currencies: [currency], multiCurrency: false } },
  );
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const readings = (p: Parsed, row: number) => {
  const c = p.checks.clarifications.find((q) => q.kind === "amount" && q.row === row);
  return c?.kind === "amount" ? c.readings.map((r) => r.value) : null;
};

describe("IMP-02@PoC FR 9: a cheque's number is no sum whatever stands beside it (#2472)", () => {
  it.each([
    [
      "consecutive cheques beside a running number",
      [
        "Sr No,Date,Description,Withdrawal,Cheque",
        "1,2026-07-10,SAMPLE A,450.00,100234",
        "2,2026-07-11,SAMPLE B,1200.00,100235",
        "3,2026-07-12,SAMPLE C,70.00,100236",
      ],
    ],
    [
      "consecutive cheques beside sums of 1.00",
      [
        "Date,Description,Withdrawal,Cheque",
        "2026-07-10,SAMPLE A,1.00,100234",
        "2026-07-11,SAMPLE B,1.00,100235",
        "2026-07-12,SAMPLE C,450.00,100236",
      ],
    ],
    [
      "«Withdrawal Amt»",
      [
        "Date,Description,Withdrawal Amt,Cheque",
        "2026-07-10,SAMPLE A,450.00,100234",
        "2026-07-11,SAMPLE B,1200.00,100235",
      ],
    ],
  ])("IMP-02@PoC FR 9: %s — the rows are unread and marked", (_, lines) => {
    const p = parse(lines, "INR");
    expect(amounts(p)).toEqual(lines.slice(1).map(() => undefined));
    for (const e of p.events.events) expect(e.flags).toContain("amount-unreadable");
  });

  it("IMP-02@PoC FR 9: «Withdrawal Amt» and «Deposit Amt» with a cheque read as before", () => {
    const p = parse(
      [
        "Date,Description,Cheque,Withdrawal Amt,Deposit Amt",
        "2026-07-10,SAMPLE A,100234,450.00,",
        "2026-07-11,SAMPLE B,,,1200.00",
      ],
      "INR",
    );
    expect(amounts(p)).toEqual(["-450.00", "1200.00"]);
  });
});

describe("IMP-05@PoC FR 7: a conflict in the operation column is never settled in silence (#2471)", () => {
  const file = (currency: string, rules: Rules, ...rows: string[]) =>
    parse(
      [
        "Date;Description;Card amount;Operation amount;Operation currency",
        ...rows.map((r, i) => `2026-03-1${i};S${i};${r}`),
      ],
      currency,
      rules,
    );
  const conflict = ["-950;-950.000;EUR", ";-12,50;EUR", ";-8.400;EUR"];

  it.each([
    ["a decimal comma", { numbers: { decimalSeparator: "," } }],
    ["ambiguous whole numbers as decimals", { numbers: { ambiguousIntegers: "decimals" } }],
  ] as const)("IMP-05@PoC FR 7: a recipe with %s does not take the question off", (_, rules) => {
    expect(readings(file("EUR", rules, ...conflict), 4)).toEqual(["-8400", "-8.40"]);
  });

  it("IMP-05@PoC FR 7: a recipe's comma against the column's own «-7.50» is asked", () => {
    const p = file(
      "EUR",
      { numbers: { decimalSeparator: "," } },
      "-950,50;;EUR",
      ";-7.50;EUR",
      ";-8.400;EUR",
    );
    expect(readings(p, 4)).toEqual(["-8400", "-8.40"]);
  });

  it("IMP-05@PoC FR 7: `ambiguousIntegers` settles no proven file — «-8.400» is still asked", () => {
    const p = file("EUR", { numbers: { ambiguousIntegers: "decimals" } }, "-950,50;;EUR", ";-8.400;EUR");
    expect(readings(p, 3)).toEqual(["-8400", "-8.40"]);
  });

  it("IMP-05@PoC FR 7: a recipe's comma with no evidence against it asks nothing", () => {
    const p = file(
      "EUR",
      { numbers: { decimalSeparator: "," } },
      "-950,50;;EUR",
      ";-8.400;EUR",
      ";-8.123;EUR",
    );
    expect(p.checks.clarifications).toEqual([]);
    expect(p.events.events.map((e) => e.flags)).toEqual([[], [], []]);
  });

  it("IMP-05@PoC FR 7: a yen «-8.000» under disagreeing proofs is asked", () => {
    const p = file("JPY", {}, "-950;-950.000;JPY", "-1200;-12,50;USD", ";-8.000;JPY");
    expect(readings(p, 4)).toEqual(["-8000", "-8"]);
  });

  it("IMP-05@PoC FR 7: under disagreeing proofs a pair's own operation stays the card's amount", () => {
    const p = file("EUR", {}, ...conflict);
    expect(p.events.events[0]!.original).toEqual({ amount: "-950.00", currency: "EUR" });
  });

  it("IMP-05@PoC FR 7: a column that shows both marks without a pair is asked", () => {
    const p = file("EUR", {}, "-950,50;;EUR", ";-12,50;EUR", ";-7.50;EUR", ";-8.400;EUR");
    expect(readings(p, 5)).toEqual(["-8400", "-8.40"]);
  });

  it.each([
    ["written as the card's cells", ["-950,50;;EUR", "-8.400;-8.400;EUR", ";-9.300;EUR"], 4],
    ["of the card's own column", ["-950,50;;EUR", "-8.400;;EUR", ";-7;EUR"], 3],
    ["of the file's own mark", ["-950,50;;EUR", ";-8,400;EUR"], 3],
    ["that is a zero", ["-950,50;;EUR", ";0.000;EUR", ";-7;EUR"], 3],
  ])("IMP-05@PoC FR 7: a cell %s is not asked", (_, rows, row) => {
    expect(readings(file("EUR", {}, ...rows), row)).toBeNull();
  });

  it("IMP-05@PoC FR 7: an asked «-8.400» is not marked as too precise as well", () => {
    const p = file("EUR", {}, "-950,50;;EUR", ";-8.400;EUR");
    expect(p.events.events[1]!.flags).toEqual([]);
  });

  it("IMP-05@PoC FR 7: a row the balances confirm is not asked", () => {
    const p = parse(
      [
        "Date;Description;Card amount;Operation amount;Operation currency;Balance",
        "2026-03-10;A;-950,50;;EUR;20000,00",
        "2026-03-11;B;;-8.400;EUR;11600,00",
        "2026-03-12;C;-100,00;;EUR;11500,00",
      ],
      "EUR",
    );
    expect(amounts(p)[1]).toBe("-8400");
    expect(readings(p, 3)).toBeNull();
  });
});

it("IMP-02@PoC FR 9: only whole numbers under a document's name are document numbers (#2472)", () => {
  const column = (header: string, ...cells: string[]) => documentNumbers({ header, cells } as never);
  expect(column("Cheque", "100234", "", "100235")).toBe(true);
  expect(column("Quantity", "100234", "100235")).toBe(false);
  expect(column("Cheque", "45.50", "100235")).toBe(false);
  expect(column("Cheque", "", "")).toBe(false);
});
