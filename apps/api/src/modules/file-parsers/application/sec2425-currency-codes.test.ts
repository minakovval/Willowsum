import { describe, expect, it } from "vitest";
import { analyzeTable } from "../domain/analysis.ts";
import { parseStatement } from "./parse-statement.ts";

/** IMP-02@PoC FR 9 (#2290, #2303): numeric codes of a currency are never dropped silently. SYNTHETIC rows. */
const parse = (lines: readonly string[], currency = "UAH") =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n") + "\n"),
    {},
    { rules: {}, today: "2026-12-22", account: { currencies: [currency], multiCurrency: false } },
  );
const table = (header: string, cells: readonly string[]) => [
  `Date,Description,Amount,${header}`,
  ...cells.map((c, i) => `2026-07-${10 + i},SAMPLE ${i},-${10 + i}.00,${c}`),
];
const roles = (p: ReturnType<typeof parse>) => p.analysis.columns.map((c) => c.role.chosen.value);
const NINE = Array.from({ length: 9 }, () => "840");

describe("IMP-02@PoC FR 9: a column of currency codes under an unknown name", () => {
  it.each(["ISO", "Код", "Вал", "TxnCurrency", "Code", ""])(
    "IMP-02@PoC FR 9: «%s» of 840 with one empty or unknown cell is never booked in the account's UAH",
    (header) => {
      for (const last of ["", "944"]) {
        const p = parse(table(header, [...NINE, last]));
        const events = p.events.events;
        expect(events.map((e) => e.legs[0]?.currency)).not.toContain("UAH");
        for (const e of events.slice(0, 9)) {
          expect(e.legs[0]?.currency).toBe("USD");
          expect(e.flags).toContain("currency-not-in-account");
        }
        expect(p.analysis.columns.map((c) => c.role.chosen.value)).not.toContain("balance");
      }
    },
  );

  it("IMP-02@PoC FR 9: two codes among other three-digit numbers name no currency", () => {
    const lines = table("X", ["203", "840", "111", "222", "555"]);
    const p = parseStatement(
      new TextEncoder().encode(lines.join("\n")),
      {},
      { rules: {}, today: "2026-12-22" },
    );
    for (const e of p.events.events) expect(["CZK", "USD"]).not.toContain(e.legs[0]?.currency);
    expect(p.events.events).toHaveLength(5);
  });

  it("IMP-02@PoC FR 9: rare codes among empty cells name no currency", () => {
    const p = parse(table("X", ["203", "", "", ""]));
    expect(p.events.events.map((e) => e.legs[0]?.currency)).not.toContain("CZK");
  });
});

describe("IMP-02@PoC FR 9: a sum column a part of which did not read", () => {
  it.each([2, 3, 5])("IMP-02@PoC FR 9: with %s unread sums of ten «UTR No» is not the amount", (unread) => {
    const p = parse(
      [
        "Date,Description,Amount,UTR No",
        ...Array.from(
          { length: 10 },
          (_, i) => `2026-07-${10 + i},SAMPLE ${i},${i < unread ? "฿ 450" : "-20"},${500000000001 + i}`,
        ),
      ],
      "INR",
    );
    for (const e of p.events.events) expect(e.legs[0]?.amount ?? "-20").toBe("-20");
  });
});

describe("IMP-02@PoC FR 9: numbers of operations and the balance", () => {
  const rows = (header: string, cells: readonly string[]) => [
    `Date,Description,${header}`,
    ...cells.map((c, i) => `2026-07-${10 + i},SAMPLE ${i},${c}`),
  ];

  it("IMP-02@PoC FR 9: short cheque numbers are no balance", () => {
    expect(roles(parse(rows("Amount,Cheque No", ["-10,101", "-20,102", "-30,103"])))[3]).toBe("ignore");
  });

  it("IMP-02@PoC FR 9: one long number beside zero sums is no balance", () => {
    const p = parse(
      rows("Amount,X", ["0,500000000001", "0,500000000001", "-5,500000000001", "0,500000000001"]),
    );
    expect(roles(p)[3]).toBe("ignore");
  });

  it("IMP-02@PoC FR 9: a number is not its own sum: one twice the other is no balance", () => {
    const p = parse(rows("Amount,X", ["-10,500000000001", "-20,1000000000002"]));
    expect(roles(p)[3]).toBe("ignore");
  });

  it("IMP-02@PoC FR 9: «Card amount (₹)» beside a purchase in dollars is in rupees", () => {
    const lines = rows("Card amount (₹),Original amount,Original currency", [
      "-850.00,-10.00,USD",
      "-1700.00,-20.00,USD",
    ]);
    const p = parseStatement(
      new TextEncoder().encode(lines.join("\n")),
      {},
      { rules: {}, today: "2026-12-22" },
    );
    expect(p.events.events.map((e) => e.legs[0])).toEqual([
      { amount: "-850.00", currency: "INR" },
      { amount: "-1700.00", currency: "INR" },
    ]);
  });

  it("IMP-02@PoC FR 9: a long balance without a name stays when the newest row is first", () => {
    const p = parse(rows("Amount,X", ["500,900000300", "-200,899999800", "-100,900000000"]));
    expect(roles(p)[3]).toBe("balance");
  });

  it("IMP-02@PoC FR 9: beside a named balance «UTR No» is no exchange rate", () => {
    const p = parse(rows("Amount,Balance,UTR No", ["-10,90,500000000001", "-20,70,500000000002"]));
    expect(roles(p)[4]).toBe("ignore");
  });

  it("IMP-02@PoC FR 9: of «CAD$» and «USD$» filled by turns neither is the other's balance", () => {
    const p = parse(rows("Cheque Number,CAD$,USD$", ["102,-89.90,", "103,500.00,", "104,,-150.00"]), "CAD");
    expect(roles(p)).not.toContain("balance");
  });

  it("IMP-02@PoC FR 9: «Debit Card No» beside an unread «Amount» does not let «UTR No» be the amount", () => {
    const p = parse(
      rows("Amount,Debit Card No,UTR No", ["฿ 450,4321,500000000001", "฿ 20,4321,500000000002"]),
    );
    expect(p.events.events.map((e) => e.legs)).toEqual([[], []]);
  });

  it("IMP-02@PoC FR 9: a history file keeps its numbers beside an unread «Amount»", () => {
    const cells = rows("Amount,Count", ["฿ 450,3", "฿ 20,4"]).map((l) => l.split(","));
    const of = (history: boolean) =>
      analyzeTable(cells, 0, 0, { history }).columns.map((c) => c.role.chosen.value)[3];
    expect([of(true), of(false)]).toEqual(["amount", "ignore"]);
  });

  it("IMP-02@PoC FR 9: the balance check reads each cell once, however many columns of numbers there are", () => {
    const width = 100;
    const lines = [
      `Date,Description,Amount,${Array.from({ length: width }, (_, i) => `N${i} No`).join(",")}`,
      ...Array.from(
        { length: 1000 },
        (_, r) =>
          `2026-07-10,SAMPLE,-5.00,${Array.from({ length: width }, (_, i) => 500000000001 + r * 7 + i).join(",")}`,
      ),
    ];
    // Seconds when linear, over a minute when every pair of columns is compared.
    expect(roles(parse(lines))).not.toContain("balance");
  }, 30_000);
});
