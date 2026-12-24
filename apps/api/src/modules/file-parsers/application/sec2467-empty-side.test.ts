import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/** Security review of PR #2467 (IMP-02@PoC FR 9, IMP-05@PoC FR 7). SYNTHETIC rows. */
const parse = (lines: readonly string[], currency?: string) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    {
      rules: {},
      today: "2026-12-22",
      ...(currency ? { account: { currencies: [currency], multiCurrency: false } } : {}),
    },
  );
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const roles = (p: Parsed) => p.analysis.columns.map((c) => c.role.chosen.value);
const asked = (p: Parsed) => p.checks.clarifications.flatMap((c) => (c.kind === "amount" ? [c.row] : []));
const file = (header: string, ...rows: string[]) => [
  `Date,Description,${header}`,
  ...rows.map((r, i) => `2026-07-1${i},SAMPLE ${i},${r}`),
];

describe("IMP-02@PoC FR 9: an empty side makes no pair beside another sum (#2465)", () => {
  it("IMP-02@PoC FR 9: an account number in «Дебет» is no sum beside «Сума платежу»", () => {
    const p = parse(
      file("Дебет,Кредит,Сума платежу", "26001234,,-450.00", "26001234,,-1200.00", "26001235,,-60.00"),
      "UAH",
    );
    expect(amounts(p)).toEqual(["-450.00", "-1200.00", "-60.00"]);
  });

  it.each(["Billing amount", "Net amount", "Kwota", "Betrag", "Total", "Value"])(
    "IMP-02@PoC FR 9: «%s» with its own signs stays the sum beside «Debit» and an empty «Credit»",
    (name) => {
      const p = parse(file(`${name},Debit,Credit`, "-450.00,2.00,", "-1200.00,3.00,", "60.00,60.00,"), "INR");
      expect(amounts(p)).toEqual(["-450.00", "-1200.00", "60.00"]);
    },
  );

  it.each(["Tax Amount", "Balance", "Service Tax", "Limit", "UTR", "Exchange rate", "MCC"])(
    "IMP-02@PoC FR 9: «%s» is no such sum — the filled side is read",
    (name) => {
      const v =
        name === "UTR"
          ? ["500000000001", "500000000002"]
          : name === "MCC"
            ? ["5411", "5812"]
            : ["21.00", "57.00"];
      const p = parse(file(`Withdrawal,Deposit,${name}`, `450.00,,${v[0]}`, `1200.00,,${v[1]}`), "INR");
      expect(amounts(p)).toEqual(["-450.00", "-1200.00"]);
    },
  );

  it("IMP-02@PoC FR 9: «Amount» stays the sum beside «Debit Amount» and an empty «Credit Amount»", () => {
    const p = parse(file("Amount,Debit Amount,Credit Amount", "-450.00,2.00,", "-1200.00,3.00,"), "INR");
    expect(amounts(p)).toEqual(["-450.00", "-1200.00"]);
  });

  it("IMP-02@PoC FR 9: two empty sides are no pair", () => {
    const p = parse(file("Kwota,Debit Amount,Credit Amount", "-450.00,,", "1200.00,,"), "INR");
    expect(amounts(p)).toEqual(["-450.00", "1200.00"]);
  });
});

describe("IMP-02@PoC FR 9: an unread sum takes no other number (#2427), the rest of the guards", () => {
  it.each(["Сума податку", "Податок", "Outstanding Amount", "Limit Amount", "Fee Amount"])(
    "IMP-02@PoC FR 9: an unread «Amount» does not take «%s»",
    (name) => {
      const p = parse(file(`Amount,${name}`, "฿ 450,21.00", "฿ 1200,57.00"), "INR");
      expect(amounts(p)).toEqual([undefined, undefined]);
    },
  );

  it("IMP-02@PoC FR 9: an unread «Amount» beside a side that reads leaves «Total» out", () => {
    const p = parse(file("Amount,Withdrawal,Total", "฿ 450,450.00,21.00", "฿ 1200,1200.00,57.00"), "INR");
    expect(amounts(p)).not.toContain("21.00");
    expect(roles(p)[4]).toBe("ignore");
  });

  it("IMP-02@PoC FR 9: a number printed with separators («Slip No») beside a lone side is no sum", () => {
    const p = parse(file("Withdrawal,Slip No", '450.00,"1,001"', '1200.00,"1,002"'), "INR");
    expect(amounts(p)).toEqual([undefined, undefined]);
  });

  it("IMP-02@PoC FR 9: a «Deposit» column of dates is no unread sum", () => {
    const p = parse(file("Deposit,Total", "2026-07-10,-450.00", "2026-07-11,-1200.00"), "INR");
    expect(amounts(p)).toEqual(["-450.00", "-1200.00"]);
  });
});

describe("IMP-05@PoC FR 7: what the operation column's pairs prove (#2446)", () => {
  const operation = (currency: string | undefined, ...rows: string[]) =>
    parse(
      [
        "Date;Description;Card amount;Operation amount;Operation currency",
        ...rows.map((r, i) => `2026-03-1${i};S${i};${r}`),
      ],
      currency,
    );

  it("IMP-05@PoC FR 7: a pair in another currency proves no mark", () => {
    const p = operation("EUR", "-950;-950.000;USD", ";-8.400;EUR");
    expect(asked(p)).toContain(3);
  });

  it("IMP-05@PoC FR 7: a pair of zeros proves nothing and spoils no proof", () => {
    expect(amounts(operation("EUR", "0;0.000;EUR", "-950;-950.000;EUR", ";-8.400;EUR"))[2]).toBe("-8.40");
  });

  it("IMP-05@PoC FR 7: one cell printed otherwise than the card's — the card's column proves nothing", () => {
    const p = operation("EUR", "-12.500;-12.500;EUR", "-1,5;-1.5;EUR", ";-8.400;EUR");
    expect(asked(p)).toContain(4);
  });

  it("IMP-05@PoC FR 7: the original amount beside a card amount is read by the proven mark", () => {
    const p = operation("EUR", "-950;-950.000;EUR", "-7.75;-8.400;USD", ";-3.200;EUR");
    expect(p.events.events[1]!.original).toEqual({ amount: "-8.40", currency: "USD" });
  });

  it("IMP-05@PoC FR 7: a pair proves the mark where the account's currency is not known", () => {
    expect(amounts(operation(undefined, "-950;-950.000;EUR", ";-8.400;EUR"))[1]).toBe("-8.40");
  });

  it("IMP-05@PoC FR 7: a cell with its own mark keeps it", () => {
    expect(amounts(operation("EUR", "-950;-950.000;EUR", ";-12,50;EUR"))[1]).toBe("-12.50");
  });
});
