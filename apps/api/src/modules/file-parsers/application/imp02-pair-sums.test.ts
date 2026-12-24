import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import { numberCell, readNumber } from "../domain/values.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-02@PoC FR 9 (#2283) and IMP-05@PoC FR 7 (#2287): Indian digit grouping; a cell of a debit and credit pair that
 * did not read is never a zero; «Debit Amount» beside «Credit Amount» is a pair. SYNTHETIC rows.
 */
const bytes = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\n") + "\n");
const parse = (lines: readonly string[], currency?: string) =>
  parseStatement(
    bytes(lines),
    {},
    {
      rules: {},
      today: "2026-12-22",
      ...(currency ? { account: { currencies: [currency], multiCurrency: false } } : {}),
    },
  );
type Parsed = ReturnType<typeof parse>;
const roles = (p: Parsed) => p.analysis.columns.map((c) => c.role.chosen.value);
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const balances = (p: Parsed) => p.events.events.map((e) => e.balance);
const flags = (p: Parsed) => p.events.events.map((e) => e.flags);
const fileFlags = (p: Parsed) => p.checks.flags.map((f) => f.code);
const read = (cell: string, mark: "." | "," = ".") => {
  const n = numberCell(cell);
  return n ? (readNumber(n, mark)?.value ?? null) : null;
};

const HDFC = "Date;Narration;Withdrawal Amt.;Deposit Amt.;Closing Balance";
const indian = (
  deposit: string,
  withdrawal = "0.00",
  closing = ["135000.00", "134550.00", "131300.00", "131912.00"],
) =>
  [
    HDFC,
    `01/04/2026;SALARY EXAMPLE LTD;${withdrawal};${deposit};${closing[0]}`,
    `13/04/2026;SHOP ONE;450.00;0.00;${closing[1]}`,
    `15/04/2026;SHOP TWO;3,250.00;0.00;${closing[2]}`,
    `28/04/2026;REFUND SHOP;0.00;612.00;${closing[3]}`,
  ].map((l) => l.replaceAll(";", "\t"));
const INDIAN_SUMS = ["125000.00", "-450.00", "-3250.00", "612.00"];

describe("IMP-05@PoC FR 7: Indian digit grouping (#2287)", () => {
  it.each([
    ["1,25,000.00", "125000.00"],
    ["12,34,567.00", "1234567.00"],
    ["1,23,45,678", "12345678"],
    ["-1,25,000.00", "-125000.00"],
    ["(1,25,000.00)", "-125000.00"],
    ["125,000.00", "125000.00"],
  ])("IMP-05@PoC FR 7: «%s» reads %s", (cell, value) => expect(read(cell)).toBe(value));

  it("IMP-05@PoC FR 7: «1.250,00» reads as before", () => expect(read("1.250,00", ",")).toBe("1250.00"));

  it.each(["1,25", "1,25,00", "1.25.000,00", "1 25 000", "123,45,000", "1,250,00", "10,12,2026", "1'25'000"])(
    "IMP-05@PoC FR 7: «%s» is no Indian number",
    (cell) => {
      expect(read(cell, ".")).toBeNull();
      if (cell !== "1,25") expect(read(cell, ",")).toBeNull();
    },
  );

  it("IMP-05@PoC FR 7: an Indian number is no number under the decimal comma", () =>
    expect(read("1,25,000", ",")).toBeNull());

  it.each([
    ["grouped beside «0.00»", indian("1,25,000.00")],
    ["grouped beside an empty cell", indian("1,25,000.00", "")],
    ["western grouping", indian("125,000.00")],
    [
      "grouped balances",
      indian("1,25,000.00", "0.00", ["1,35,000.00", "1,34,550.00", "1,31,300.00", "1,31,912.00"]),
    ],
  ])("IMP-05@PoC FR 7: %s — every row is read and the balances agree", (_, lines) => {
    for (const account of [undefined, "INR"]) {
      const p = parse(lines, account);
      expect(amounts(p)).toEqual(INDIAN_SUMS);
      expect(fileFlags(p)).not.toContain("balance-not-checked");
      expect(fileFlags(p)).not.toContain("checksum-mismatch");
    }
  });

  it("IMP-05@PoC FR 7: a single signed amount column and its balances in Indian grouping", () => {
    const p = parse([
      "Date,Description,Amount,Balance",
      '2026-04-01,SALARY,"12,34,567.00","12,44,567.00"',
      '2026-04-02,SHOP,"-1,25,000.00","11,19,567.00"',
      '2026-04-03,SHOP,-450.00,"11,19,117.00"',
    ]);
    expect(amounts(p)).toEqual(["1234567.00", "-125000.00", "-450.00"]);
    expect(balances(p)).toEqual(["1244567.00", "1119567.00", "1119117.00"]);
  });

  it("IMP-05@PoC FR 7: «13.300» of a three-decimal currency beside Indian sums is still a thousand or a fraction as before", () => {
    const lines = (sum: string) => [
      "Date,Description,Amount",
      `2026-04-01,A,"${sum}"`,
      "2026-04-02,B,13.300",
    ];
    const grouped = parse(lines("1,25,000.00"), "KWD");
    const western = parse(lines("125,000.00"), "KWD");
    expect(amounts(grouped)).toEqual(western.events.events.map((e) => e.legs[0]?.amount));
    expect(flags(grouped)).toEqual(flags(western));
  });
});

const quoted = (c: string) => (c.includes(",") && !c.startsWith('"') ? `"${c}"` : c);
const pair = (rows: readonly (readonly [string, string])[], headers = "Debit,Credit") => [
  `Date,Description,${headers}`,
  ...rows.map(
    ([debit, credit], i) =>
      `2026-04-${String(i + 1).padStart(2, "0")},row ${i},${quoted(debit)},${quoted(credit)}`,
  ),
];
const tenRows = (first: readonly [string, string]) =>
  pair([first, ...Array.from({ length: 9 }, (_, i) => [`${i + 1}0.00`, "0.00"] as const)]);

describe("IMP-05@PoC FR 7: a cell of a pair that did not read is never a zero (#2287)", () => {
  it.each(["฿ 125000", "1,25,00", "450.00 Dr", "1.250.00", "#VALUE!", "see note"])(
    "IMP-05@PoC FR 7: «%s» beside «0.00» leaves the row unread",
    (cell) => {
      const p = parse(tenRows(["0.00", cell]));
      expect(amounts(p)[0]).toBeUndefined();
      expect(flags(p)[0]).toContain("amount-unreadable");
      expect(amounts(p)[1]).toBe("-10.00");
    },
  );

  it("IMP-05@PoC FR 7: also beside a sum that did read", () => {
    const p = parse(tenRows(["฿ 5", "700.00"]));
    expect(amounts(p)[0]).toBeUndefined();
    expect(flags(p)[0]).toContain("amount-unreadable");
  });

  it.each(["", "-", "—", "–", "--", "N/A", "n/a", "NA", "nil", "null", "$ -", "₹ -", "0,00"])(
    "IMP-05@PoC FR 7: «%s» stands for nothing beside a sum",
    (cell) => {
      const p = parse(tenRows([cell, "700.00"]));
      expect(amounts(p)[0]).toBe("700.00");
      expect(flags(p)[0]).not.toContain("amount-unreadable");
    },
  );

  it("IMP-05@PoC FR 7: the unread cell of the issue's file: every row unread or read, none a zero", () => {
    const p = parse(indian("฿ 125000"));
    expect(amounts(p)[0]).toBeUndefined();
    expect(flags(p)[0]).toContain("amount-unreadable");
    expect(amounts(p)).not.toContain("0.00");
  });
});

const SIDES: readonly (readonly [string, string])[] = [
  ["Debit Amount", "Credit Amount"],
  ["Credit Amount", "Debit Amount"],
  ["DEBIT_AMOUNT", "CREDIT_AMOUNT"],
  ["NET_CREDIT_AMOUNT", "NET_DEBIT_AMOUNT"],
  ["Expense amount", "Income amount"],
  ["Debit Amount", "Credit"],
  ["Сума списання", "Сума зарахування"],
];
const isOut = (h: string) => /debit|expense|списання/i.test(h);
const sided = (first: string, second: string, extra = "", cell = "") => {
  const rows = [
    ["1900.00", true],
    ["3800.00", true],
    ["5000.00", false],
  ] as const;
  return [
    `Date,Description,${first},${second}${extra}`,
    ...rows.map(([sum, income], i) => {
      const inFirst = isOut(first) !== income;
      return `2026-04-0${i + 1},row ${i},${inFirst ? sum : "0.00"},${inFirst ? "0.00" : sum}${cell}`;
    }),
  ];
};
const SIDED_SUMS = ["1900.00", "3800.00", "-5000.00"];

describe("IMP-02@PoC FR 9: amount columns named by their side are a pair (#2283)", () => {
  it.each(SIDES)("IMP-02@PoC FR 9: «%s» beside «%s» are the debit and the credit", (first, second) => {
    const p = parse(sided(first, second), "AED");
    expect(roles(p).slice(2)).toEqual(isOut(first) ? ["debit", "credit"] : ["credit", "debit"]);
    expect(amounts(p)).toEqual(SIDED_SUMS);
  });

  it("IMP-02@PoC FR 9: expenses and incomes: signs, and no wrong balance", () => {
    const p = parse(
      [
        "Date,Description,Expense amount,Income amount,Currency",
        "2026-01-04,Shop A,31.69,0,CHF",
        "2026-01-05,Shop B,44.39,0,CHF",
        "2026-01-06,Salary,0,2500.00,CHF",
        "2026-01-07,Shop C,38.01,0,CHF",
      ],
      "CHF",
    );
    expect(amounts(p)).toEqual(["-31.69", "-44.39", "2500.00", "-38.01"]);
    expect(fileFlags(p)).not.toContain("checksum-mismatch");
  });

  it("IMP-02@PoC FR 9: empty cells on the other side, «Debit Amount» first", () => {
    const p = parse(
      [
        "Posting Date,Description,Debit Amount,Credit Amount",
        "2026-10-10,A,387.68,",
        '2026-10-13,B,,"8,500.00"',
      ],
      "AED",
    );
    expect(amounts(p)).toEqual(["-387.68", "8500.00"]);
  });

  it("IMP-02@PoC FR 9: a credit column with no sum at all still makes the debits outflows", () => {
    const p = parse([
      "Date,Description,Debit Amount,Credit Amount",
      "2026-04-01,A,10.00,",
      "2026-04-02,B,20.00,",
    ]);
    expect(amounts(p)).toEqual(["-10.00", "-20.00"]);
  });

  it("IMP-02@PoC FR 9: debits already printed with a minus stay outflows and are marked", () => {
    const p = parse([
      "Date,Description,Debit Amount,Credit Amount",
      "2026-04-01,A,-10.00,",
      "2026-04-02,B,,20.00",
    ]);
    expect(amounts(p)).toEqual(["-10.00", "20.00"]);
    expect(flags(p)[0]).toContain("sign-unclear");
  });

  it("IMP-02@PoC FR 9: a fee column beside the pair stays a fee", () => {
    const p = parse(sided("Debit Amount", "Credit Amount", ",Fee", ",1.00"));
    expect(amounts(p)).toEqual(SIDED_SUMS);
    expect(p.events.events.map((e) => e.fee?.amount)).toEqual(["1.00", "1.00", "1.00"]);
  });

  it("IMP-02@PoC FR 9: a long card number beside the pair is no amount", () => {
    const p = parse(sided("Debit Amount", "Credit Amount", ",Debit Card No", ",4000111122223333"));
    expect(roles(p).slice(2, 4)).toEqual(["debit", "credit"]);
    expect(amounts(p)).toEqual(SIDED_SUMS);
  });

  it("IMP-02@PoC FR 9: a row that fills both sides is marked and the other rows keep the pair (#2432)", () => {
    const p = parse([
      "Date,Description,Debit Amount,Credit Amount",
      "2026-04-01,A,10.00,10.00",
      "2026-04-02,B,5.00,",
    ]);
    expect(roles(p).slice(2)).toEqual(["debit", "credit"]);
    expect(amounts(p)[1]).toBe("-5.00");
    expect(flags(p)[0]).toContain("sign-unclear");
  });

  it.each([
    ["one side alone", ["Date,Description,Debit Amount", "2026-04-01,A,10.00", "2026-04-02,B,5.00"]],
    [
      "«Amount» beside «Debit»/«Credit» marks",
      ["Date,Description,Amount,Type", "2026-04-01,A,10.00,Debit", "2026-04-02,B,5.00,Credit"],
    ],
    [
      "a plain «Amount» beside them",
      [
        "Date,Description,Amount,Expense amount,Income amount",
        "2026-04-01,A,-10.00,10.00,",
        "2026-04-02,B,5.00,,5.00",
      ],
    ],
    [
      "limits",
      [
        "Date,Description,Amount,Credit limit,Available credit",
        "2026-04-01,A,-10.00,500.00,400.00",
        "2026-04-02,B,-5.00,500.00,395.00",
      ],
    ],
    [
      "card and operation sums",
      [
        "Date,Description,Card amount,Operation amount,Currency",
        "2026-04-01,A,-10.00,-2.00,USD",
        "2026-04-02,B,-5.00,-1.00,USD",
      ],
    ],
  ])("IMP-02@PoC FR 9: %s — no pair is made of amount columns", (_, lines) => {
    const p = parse(lines);
    expect(roles(p)).not.toContain("debit");
    // As read before this change: «Debit» in the «Type» column signs its own amount.
    expect(amounts(p)[0]).toBe(
      lines[1]!.includes("10.00,Debit") || lines[1]!.includes("-10.00") ? "-10.00" : "10.00",
    );
  });

  it.each([
    ["a total row", "total,,5700.00,5000.00,300.00,"],
    ["a total row labelled in the description", ",Total,5700.00,5000.00,300.00,"],
  ])("IMP-02@PoC FR 9: the Mercado Pago shape with %s — the payout is an outflow (#2283)", (_, last) => {
    const p = parse([
      "DATE,DESCRIPTION,NET_CREDIT_AMOUNT,NET_DEBIT_AMOUNT,MP_FEE_AMOUNT,BALANCE_AMOUNT",
      "2026-05-14,Synthetic sale 1,1900.00,0.00,100.00,11900.00",
      "2026-05-15,Synthetic sale 2,3800.00,0.00,200.00,15700.00",
      "2026-05-19,Synthetic payout,0.00,5000.00,0.00,10700.00",
      last,
    ]);
    expect(roles(p).slice(2, 4)).toEqual(["credit", "debit"]);
    expect(amounts(p).slice(0, 3)).toEqual(["1900.00", "3800.00", "-5000.00"]);
    expect(p.events.events.filter((e) => e.date !== null)).toHaveLength(3);
    expect(p.events.events.slice(0, 2).map((e) => e.fee?.amount)).toEqual(["100.00", "200.00"]);
    expect(fileFlags(p)).not.toContain("checksum-mismatch");
  });

  it.each(["Fee Amount", "FEE_AMOUNT", "MP_FEE_AMOUNT", "Commission amount"])(
    "IMP-02@PoC FR 9: «%s» beside the pair stays a fee",
    (header) => {
      const p = parse(sided("Debit Amount", "Credit Amount", `,${header}`, ",1.00"));
      expect(amounts(p)).toEqual(SIDED_SUMS);
      expect(p.events.events.map((e) => e.fee?.amount)).toEqual(["1.00", "1.00", "1.00"]);
    },
  );

  it("IMP-02@PoC FR 9: «BALANCE_AMOUNT» beside the pair stays the balance and tells whether the fee is included", () => {
    const p = parse([
      "DATE,DESCRIPTION,CREDIT_AMOUNT,DEBIT_AMOUNT,Fee,BALANCE_AMOUNT",
      "2026-05-14,Synthetic sale 1,1900.00,0.00,100.00,11900.00",
      "2026-05-15,Synthetic sale 2,3800.00,0.00,200.00,15700.00",
      "2026-05-19,Synthetic payout,0.00,5000.00,0.00,10700.00",
    ]);
    expect(balances(p)).toEqual(["11900.00", "15700.00", "10700.00"]);
    expect(p.events.events.slice(0, 2).map((e) => e.feeIncluded)).toEqual([true, true]);
  });

  it("IMP-02@PoC FR 9: a history file keeps its reading (BUD-21)", () => {
    const lines = sided("Expense amount", "Income amount", ",Category", ",Food");
    const h = parseHistory(bytes(lines));
    expect(h.columns.map((c) => c.role.chosen.value)).not.toContain("credit");
  });

  it("IMP-02@PoC FR 9: a wide file of many columns parses in linear time", () => {
    const names = Array.from({ length: 200 }, (_, i) => `Col ${i}`);
    const started = performance.now();
    parse([
      `Date,Debit Amount,Credit Amount,${names.join(",")}`,
      ...Array.from({ length: 500 }, () => `2026-04-01,1.00,,${names.map(() => "x").join(",")}`),
    ]);
    expect(performance.now() - started).toBeLessThan(20_000);
  });

  it("IMP-02@PoC FR 9: the engine's version names the change", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(13);
  });
});
