import { describe, expect, it } from "vitest";
import { PARSE_ENGINE_VERSION } from "../adapters/isolation/run.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-02@PoC FR 9 and IMP-05@PoC FR 7 (#2427, #2432, #2446, #2459): a sum that did not read stays unread and no other
 * number takes its place. SYNTHETIC rows.
 */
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
const roles = (p: Parsed) => p.analysis.columns.map((c) => c.role.chosen.value);
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.amount);
const currencies = (p: Parsed) => p.events.events.map((e) => e.legs[0]?.currency);
const flags = (p: Parsed) => p.events.events.map((e) => e.flags);
const unread = (p: Parsed) => {
  expect(amounts(p)).toEqual(p.events.events.map(() => undefined));
  for (const f of flags(p)) expect(f).toContain("amount-unreadable");
};

describe("IMP-02@PoC FR 9: an unread sum takes no other number (#2427)", () => {
  it.each(["INR", undefined])(
    "IMP-02@PoC FR 9: unread «Withdrawal»/«Deposit» beside «UTR No» are unread (%s)",
    (account) => {
      unread(
        parse(
          [
            "Date,Description,Withdrawal,Deposit,UTR No",
            "2026-07-10,SAMPLE A,฿ 450,,500000000001",
            "2026-07-11,SAMPLE B,,฿ 1200,500000000002",
            "2026-07-13,SAMPLE C,฿ 60,,500000000003",
          ],
          account,
        ),
      );
    },
  );

  it.each(["Amount Paid", "Paid Amount", "Withdrawal", "Deposit", "Money out"])(
    "IMP-02@PoC FR 9: an unread «%s» alone beside «UTR No» is unread",
    (header) => {
      unread(
        parse([
          `Date,Description,${header},UTR No`,
          "2026-07-10,SAMPLE A,฿ 450,500000000001",
          "2026-07-11,SAMPLE B,฿ 1200,500000000002",
        ]),
      );
    },
  );

  it.each(["Tax Amount", "Amount Available", "Available Amount", "GST Amount"])(
    "IMP-02@PoC FR 9: an unread «Amount» does not take «%s»",
    (header) => {
      for (const account of [undefined, "INR"])
        unread(
          parse(
            [
              `Date,Description,Amount,${header}`,
              "2026-07-10,SAMPLE A,฿ 450,21.00",
              "2026-07-11,SAMPLE B,฿ 1200,57.00",
            ],
            account,
          ),
        );
    },
  );

  it.each([
    ["Кредит", "UA213223130000026007233566001"],
    ["Дебет", "Картка *1234"],
    ["Paid out", "Card 1234"],
  ])("IMP-02@PoC FR 9: «%s» that holds accounts («%s») is no unread sum", (side, cell) => {
    for (const header of ["Разом", "Payment", "Amount incl. fee", "Сума з ПДВ"]) {
      const p = parse(
        [`Date,Description,${side},${header}`, `2026-07-10,A,${cell},-450.00`, `2026-07-11,B,${cell},-12.00`],
        "UAH",
      );
      expect(amounts(p)).toEqual(["-450.00", "-12.00"]);
    }
    unread(
      parse([
        `Date,Description,${side},UTR No`,
        `2026-07-10,A,${cell},500000000001`,
        `2026-07-11,B,${cell},500000000002`,
      ]),
    );
  });

  it("IMP-02@PoC FR 9: «Tax Amount» as the only sum that reads stays as it was", () => {
    expect(amounts(parse(["Date,Description,Tax Amount", "2026-07-10,A,21.00"]))).toEqual(["21.00"]);
  });

  it("IMP-02@PoC FR 9: a pair of sides with debits only that reads is unchanged", () => {
    const p = parse([
      "Date,Description,Withdrawal,Deposit,UTR No",
      "2026-07-10,A,450.00,0.00,500000000001",
      "2026-07-11,B,12.00,0.00,500000000002",
    ]);
    expect(amounts(p)).toEqual(["-450.00", "-12.00"]);
  });

  it("IMP-02@PoC FR 9: one side unread — the other alone is no pair, and no number replaces either", () => {
    unread(
      parse([
        "Date,Description,Withdrawal,Deposit,UTR No",
        "2026-07-10,A,450.00,,500000000001",
        "2026-07-11,B,,฿ 1200,500000000002",
      ]),
    );
  });

  it.each(["INR", "USD", undefined])(
    "IMP-02@PoC FR 9: «Country Code» 840 names no currency (account %s)",
    (account) => {
      const p = parse(
        [
          "Date,Description,Amount,Country Code",
          "2026-07-10,A,-450.00,840",
          "2026-07-11,B,-12.00,840",
          "2026-07-12,C,-13.00,840",
        ],
        account,
      );
      expect(amounts(p)).toEqual(["-450.00", "-12.00", "-13.00"]);
      expect(currencies(p)).toEqual([0, 1, 2].map(() => account ?? null));
    },
  );
});

describe("IMP-02@PoC FR 9: a number is no sum beside one side (#2465)", () => {
  const file = (header: string, rows: readonly string[]) => [`Date,Description,${header}`, ...rows];
  const numbers = ["500000000001", "500000000002"];
  const lone = (header: string, name: string) =>
    parse(
      file(
        `${header},${name}`,
        numbers.map((n, i) => `2026-07-1${i},SAMPLE,${(i + 1) * 450}.00,${n}`),
      ),
      "INR",
    );

  it.each(["UTR No", "Cheque No", "Reference", "Transaction ID", "UTR", "RRN"])(
    "IMP-02@PoC FR 9: a lone side beside «%s» leaves the rows unread",
    (name) => {
      for (const header of ["Withdrawal", "Deposit"]) unread(lone(header, name));
    },
  );

  it.each([
    ["Withdrawal,Deposit", "450.00,", "1200.00,", ["-450.00", "-1200.00"]],
    ["Withdrawal,Deposit", ",450.00", ",1200.00", ["450.00", "1200.00"]],
    ["Debit,Credit", "450.00,-", "1200.00,-", ["-450.00", "-1200.00"]],
    ["Money out,Money in", "450.00,", "1200.00,", ["-450.00", "-1200.00"]],
  ])("IMP-02@PoC FR 9: «%s» with one side empty («%s») reads as a pair", (header, a, b, expected) => {
    for (const name of ["UTR No", "Cheque No"]) {
      const p = parse(
        file(`${header},${name}`, [`2026-07-10,A,${a},${numbers[0]}`, `2026-07-11,B,${b},${numbers[1]}`]),
        "INR",
      );
      expect(amounts(p)).toEqual(expected);
      expect(p.events.events.map((e) => e.fee)).toEqual([null, null]);
    }
  });

  it("IMP-02@PoC FR 9: an «Amount» column stays the sum beside an empty side", () => {
    const p = parse(
      file("Amount,Withdrawal,Deposit", ["2026-07-10,A,-450.00,450.00,", "2026-07-11,B,-12.00,12.00,"]),
      "INR",
    );
    expect(amounts(p)).toEqual(["-450.00", "-12.00"]);
    expect(roles(p)[2]).toBe("amount");
  });
});

describe("IMP-02@PoC FR 9: a row with sums on both sides (#2432)", () => {
  const file = (extra: readonly string[] = []) => [
    "Date,Description,Debit Amount,Credit Amount",
    "2026-05-14,Synthetic shop,450.00,0.00",
    "2026-05-15,Synthetic salary,0.00,1900.00",
    ...extra,
  ];

  it("IMP-02@PoC FR 9: that row is marked and the others are a debit and a credit", () => {
    const p = parse(file(["2026-05-16,Synthetic correction,10.00,25.00"]), "UAH");
    expect(roles(p).slice(2)).toEqual(["debit", "credit"]);
    expect(amounts(p)).toEqual(["-450.00", "1900.00", "15.00"]);
    expect(flags(p).map((f) => f.includes("sign-unclear"))).toEqual([false, false, true]);
  });

  it("IMP-02@PoC FR 9: the same past row 1000", () => {
    const many = Array.from({ length: 1100 }, () => "2026-05-14,Synthetic shop,1.00,0.00");
    const p = parse([...file(many), "2026-05-16,Synthetic correction,10.00,25.00"], "UAH");
    expect(amounts(p)[0]).toBe("-450.00");
    expect(flags(p).at(-1)).toContain("sign-unclear");
    expect(flags(p).filter((f) => f.includes("sign-unclear"))).toHaveLength(1);
  });

  it("IMP-02@PoC FR 9: a file where every row fills both sides warns on every row", () => {
    const p = parse(["Date,Description,Debit Amount,Credit Amount", "2026-05-14,A,10.00,10.00"]);
    for (const f of flags(p)) expect(f).toContain("sign-unclear");
  });

  it("IMP-02@PoC FR 9: «Debit» and «Credit» alone mark that row too", () => {
    const p = parse([
      "Date,Description,Debit,Credit",
      "2026-05-14,A,450.00,0.00",
      "2026-05-15,B,10.00,25.00",
    ]);
    expect(flags(p).map((f) => f.includes("sign-unclear"))).toEqual([false, true]);
  });

  it("IMP-02@PoC FR 9: zeros, empty cells and dashes on the other side mark nothing", () => {
    const p = parse([
      "Date,Description,Debit Amount,Credit Amount",
      "2026-05-14,A,450.00,0.00",
      "2026-05-15,B,0,25.00",
      "2026-05-16,C,-,5.00",
      "2026-05-17,D,7.00,",
    ]);
    expect(amounts(p)).toEqual(["-450.00", "25.00", "5.00", "-7.00"]);
    for (const f of flags(p)) expect(f).not.toContain("sign-unclear");
  });
});

describe("IMP-05@PoC FR 7: the operation column's mark is proven by its own pairs (#2446)", () => {
  const file = (first: string, b = "-8.400", currency = "EUR") => [
    "Date;Description;Card amount;Operation amount;Operation currency",
    `2026-03-10;A;${first};${currency}`,
    `2026-03-11;B;;${b};${currency}`,
  ];

  it.each(["-950;-950.000", "-12,50;-12.500"])(
    "IMP-05@PoC FR 7: the pair «%s» reads the row without a card amount as -8.40",
    (first) => {
      const p = parse(file(first), "EUR");
      expect(amounts(p)[1]).toBe("-8.40");
      expect(p.events.events[1]!.flags).not.toContain("precision-exceeds-currency");
      expect(p.checks.clarifications.filter((c) => c.kind === "amount" && c.row === 3)).toEqual([]);
    },
  );

  it("IMP-05@PoC FR 7: the pair reads a KWD operation with three decimals and asks nothing", () => {
    const p = parse(file("-950;-950.000", "-8.400", "KWD"), "KWD");
    expect(amounts(p)[1]).toBe("-8.400");
    expect(p.checks.clarifications.filter((c) => c.kind === "amount" && c.row === 3)).toEqual([]);
  });

  it("IMP-05@PoC FR 7: without a pair the card column proves nothing — the amount is asked about", () => {
    const p = parse(
      [
        "Date;Description;Card amount;Operation amount;Operation currency",
        "2026-03-10;A;-950;;EUR",
        "2026-03-11;B;;-8.400;EUR",
      ],
      "EUR",
    );
    expect(p.checks.clarifications).toContainEqual(expect.objectContaining({ kind: "amount", row: 3 }));
  });

  it("IMP-05@PoC FR 7: a whole number printed alike shows no format — the amount is asked about", () => {
    const p = parse(file("-950;-950"), "EUR");
    expect(p.checks.clarifications).toContainEqual(expect.objectContaining({ kind: "amount", row: 3 }));
  });

  it("IMP-05@PoC FR 7: pairs that write the two columns both ways and alike disagree — asked about", () => {
    const p = parse(
      [
        "Date;Description;Card amount;Operation amount;Operation currency",
        "2026-03-10;A;-950;-950.000;EUR",
        "2026-03-11;B;-12.500;-12.500;EUR",
        "2026-03-12;C;;-8.400;EUR",
      ],
      "EUR",
    );
    expect(p.checks.clarifications).toContainEqual(expect.objectContaining({ kind: "amount", row: 4 }));
  });
});

describe("IMP-02@PoC FR 9: «Money out»/«Money in» beside «Transaction Currency» (#2459)", () => {
  const file = (out: string, into: string, extra = "") => [
    `Date;Description;${out};${into};Transaction Currency${extra}`,
    `2026-04-01;a;210.00;;EUR${extra && ";UAH"}`,
    `2026-04-02;b;;50.00;USD${extra && ";UAH"}`,
  ];

  it.each([
    ["Money out", "Money in"],
    ["Paid out", "Paid in"],
  ])("IMP-02@PoC FR 9: «%s»/«%s» are in the printed currency", (out, into) => {
    const p = parse(file(out, into), "UAH");
    expect(amounts(p)).toEqual(["-210.00", "50.00"]);
    expect(currencies(p)).toEqual(["EUR", "USD"]);
  });

  it("IMP-02@PoC FR 9: «Money out (UAH)» stays in UAH", () => {
    const p = parse(file("Money out (UAH)", "Money in (UAH)"), "UAH");
    expect(currencies(p)).toEqual(["UAH", "UAH"]);
  });

  it("IMP-02@PoC FR 9: a column of the account's currency stays the rows'", () => {
    const p = parse(file("Money out", "Money in", ";Account currency"), "UAH");
    expect(currencies(p)).toEqual(["UAH", "UAH"]);
  });

  it("IMP-02@PoC FR 9: the engine's version names the change", () => {
    expect(Number(PARSE_ENGINE_VERSION)).toBeGreaterThanOrEqual(17);
  });
});
