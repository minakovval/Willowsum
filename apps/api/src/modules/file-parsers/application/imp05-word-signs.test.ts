import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@poc FR 5, FR 6: a printed sign the direction word denies is «знак не підтверджено» (#2291), and a credit card's
 * printed signs alone confirm nothing when most rows are positive (#2292). Marks only: the amounts are the printed ones.
 * Synthetic statements only.
 */
const account = (kind: string, currency = "CAD"): StatementOptions => ({
  account: { currencies: [currency], multiCurrency: false, kind },
});
const parse = (lines: readonly string[], statement: StatementOptions = account("current")) =>
  parseStatement(new TextEncoder().encode(lines.join("\n")), {}, statement);
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]!.amount);
const unclear = (p: Parsed) =>
  p.events.events.filter((e) => e.flags.includes("sign-unclear")).map((e) => e.row);
const bases = (p: Parsed) => p.checks.signs.rows.map((r) => r.basis);
const codes = (p: Parsed) => p.checks.flags.map((f) => f.code);
const day = (i: number) => `2026-10-${String(i + 1).padStart(2, "0")}`;

const table = (header: string, rows: readonly (readonly [string, string])[]) => [
  `Date,Description,${header},Amount`,
  ...rows.map(([word, amount], i) => `${day(i)},SAMPLE ${i},${word},${amount}`),
];
const file = (...rows: readonly (readonly [string, string])[]) => table("Type of Transaction", rows);
const OPPOSITE = file(["Debit", "128.75"], ["Debit", "46.09"], ["Credit", "-300.00"]);
const BOTH_POSITIVE = file(["Debit", "128.75"], ["Debit", "46.09"], ["Credit", "300.00"]);
const DEBIT_ONLY = file(["Debit", "128.75"], ["Debit", "46.09"]);
const KINDS = ["current", "credit-card"] as const;

describe("IMP-05@poc FR 5: direction words against the printed signs (#2291), amounts as printed", () => {
  for (const kind of KINDS) {
    it(`IMP-05@poc FR 5: ${kind}: Debit positive, Credit negative — every row «знак не підтверджено»`, () => {
      const p = parse(OPPOSITE, account(kind));
      expect(amounts(p)).toEqual(["128.75", "46.09", "-300.00"]);
      expect(unclear(p)).toEqual([2, 3, 4]);
      expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4]);
      expect(codes(p).includes("card-sign")).toBe(kind === "credit-card");
    });

    it(`IMP-05@poc FR 5: ${kind}: Debit and Credit both positive — read by the words, as before`, () => {
      const p = parse(BOTH_POSITIVE, account(kind));
      expect(amounts(p)).toEqual(["-128.75", "-46.09", "300.00"]);
      expect(bases(p)).toEqual(["direction-word", "direction-word", "direction-word"]);
      expect(unclear(p)).toEqual([]);
      expect(codes(p)).not.toContain("card-sign");
    });

    it(`IMP-05@poc FR 5: ${kind}: only Debit, all positive — «знак не підтверджено», as before`, () => {
      const p = parse(DEBIT_ONLY, account(kind));
      expect(amounts(p)).toEqual(["128.75", "46.09"]);
      expect(p.checks.signs.unconfirmed).toEqual([2, 3]);
      expect(unclear(p)).toEqual([]);
    });

    it(`IMP-05@poc FR 5: ${kind}: words that agree with the printed signs — no mark`, () => {
      const p = parse(file(["Debit", "-10.00"], ["Credit", "12.00"], ["Debit", "-1.00"]), account(kind));
      expect(amounts(p)).toEqual(["-10.00", "12.00", "-1.00"]);
      expect(bases(p)).toEqual(["printed-both-signs", "printed-both-signs", "printed-both-signs"]);
      expect(unclear(p)).toEqual([]);
      expect(codes(p)).not.toContain("card-sign");
    });
  }

  it("IMP-05@poc FR 5: only the row its word denies is marked — not a zero, an empty word or an unknown one", () => {
    const lines = file(
      ["Debit", "-10.00"],
      ["Debit", "-11.00"],
      ["Credit", "12.00"],
      ["Debit", "13.00"],
      ["Credit", "0.00"],
      ["Debit", "0.00"],
      ["", "-4.00"],
      ["", "5.00"],
    );
    expect(unclear(parse(lines))).toEqual([5]);
    // An unknown word after the sampled rows says nothing.
    const many = Array.from({ length: 1000 }, (_, i) =>
      i % 2 === 0 ? (["Debit", "-1.00"] as const) : (["Credit", "1.00"] as const),
    );
    expect(unclear(parse(file(...many, ["Reversal", "2.00"], ["Debit", "3.00"])))).toEqual([1003]);
  });

  it("IMP-05@poc FR 5: a third word or a synonym in the column does not silence the rows the words deny", () => {
    const fee = parse(file(["Debit", "128.75"], ["Debit", "46.09"], ["Credit", "-300.00"], ["Fee", "2.00"]));
    expect(amounts(fee)).toEqual(["128.75", "46.09", "-300.00", "2.00"]);
    expect(unclear(fee)).toEqual([2, 3, 4]);
    expect(fee.checks.signs.unconfirmed).toEqual([2, 3, 4]);
    const synonym = parse(file(["Debit", "128.75"], ["DR", "46.09"], ["Credit", "-300.00"]));
    expect(amounts(synonym)).toEqual(["128.75", "46.09", "-300.00"]);
    expect(synonym.checks.signs.unconfirmed).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 5: a column of categories with a few such words is no direction column — no mark", () => {
    const p = parse(
      table("Category", [
        ["Кредит", "-10.00"],
        ["Їжа", "-20.00"],
        ["Їжа", "-21.00"],
        ["Списання", "-5.00"],
        ["Їжа", "50.00"],
      ]),
    );
    expect(unclear(p)).toEqual([]);
    expect(p.checks.signs.unconfirmed).toEqual([]);
  });

  it("IMP-05@poc FR 5: «-» and «+» are direction words, not empty cells", () => {
    const p = parse(
      table("Dr/Cr", [
        ["-", "128.75"],
        ["-", "46.09"],
        ["+", "-300.00"],
      ]),
    );
    expect(amounts(p)).toEqual(["128.75", "46.09", "-300.00"]);
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 5: «N/A» is an empty cell, not a third word — the marks stay", () => {
    const p = parse(
      file(["Debit", "128.75"], ["Credit", "-300.00"], ["N/A", "1.00"], ["N/A", "2.00"], ["N/A", "3.00"]),
    );
    expect(p.checks.signs.unconfirmed).toEqual([2, 3]);
  });

  it("IMP-05@poc FR 6: a card's debt the chain does not confirm lifts no mark", () => {
    const p = parse(
      table("Type", [
        ["Debit", "-10.00,500.00"],
        ["Debit", "-20.00,480.00"],
        ["Debit", "5.00,485.00"],
        ["Credit", "30.00,700.00"],
        ["Debit", "-15.00,900.00"],
      ]).map((l, i) => (i === 0 ? `${l},Balance` : l)),
      account("credit-card"),
    );
    expect(p.checks.cardDebt).toEqual({ status: "unconfirmed" });
    expect(p.checks.signs.unconfirmed).toEqual([4]);
  });

  it("IMP-05@poc FR 6: exactly half of the positive rows unconfirmed — no «знак картки»", () => {
    const p = parse(
      table("Type", [
        ["Credit", "10.00"],
        ["Debit", "20.00"],
        ["Debit", "-5.00"],
      ]),
      account("credit-card"),
    );
    expect(p.checks.signs.unconfirmed).toEqual([3]);
    expect(codes(p)).not.toContain("card-sign");
  });

  for (const header of ["Card type", "Payment method", "Account", "Спосіб оплати"])
    it(`IMP-05@poc FR 5: «${header}» names the instrument, not the direction — no mark`, () => {
      const p = parse(
        table(header, [
          ["Credit", "-10.00"],
          ["Credit", "-11.00"],
          ["Debit", "12.00"],
        ]),
      );
      expect(amounts(p)).toEqual(["-10.00", "-11.00", "12.00"]);
      expect(unclear(p)).toEqual([]);
    });

  for (const mode of ["as-printed", "invert"] as const)
    it(`IMP-05@poc FR 5: a recipe that chose the sign («${mode}») takes no mark`, () => {
      const p = parse(OPPOSITE, {
        ...account("credit-card"),
        rules: { schemaVersion: 1, sign: { mode } } as never,
      });
      expect(unclear(p)).toEqual([]);
      if (mode === "as-printed") expect(codes(p)).not.toContain("card-sign");
    });

  it("IMP-05@poc FR 5: a recipe's «auto» leaves the engine's marks", () => {
    const p = parse(OPPOSITE, {
      ...account("current"),
      rules: { schemaVersion: 1, sign: { mode: "auto" } } as never,
    });
    expect(unclear(p)).toEqual([2, 3, 4]);
  });
});

describe("IMP-05@poc FR 5: the balance chain proves the printed signs", () => {
  const chained = (balances: readonly string[]) => [
    "Date,Type,Amount,Balance",
    ...(
      [
        ["Debit", "10.00"],
        ["Debit", "20.00"],
        ["Credit", "-5.00"],
      ] as const
    ).map(([w, a], i) => `${day(i)},${w},${a},${balances[i]}`),
  ];

  it("IMP-05@poc FR 5: rows the chain confirms take no mark; the row it cannot prove keeps it", () => {
    const p = parse(chained(["110.00", "130.00", "125.00"]));
    expect(amounts(p)).toEqual(["10.00", "20.00", "-5.00"]);
    expect(unclear(p)).toEqual([2]);
    expect(p.checks.signs.unconfirmed).toEqual([2]);
    expect(bases(p)).toEqual(["majority", "balance-chain", "balance-chain"]);
  });

  it("IMP-05@poc FR 5: an opening balance proves the first row too", () => {
    const [header, ...rows] = chained(["110.00", "130.00", "125.00"]);
    const p = parse(["Opening balance,100.00", header!, ...rows]);
    expect(unclear(p)).toEqual([]);
  });

  it("IMP-05@poc FR 5: a chain that does not hold proves nothing", () => {
    const p = parse(chained(["500.00", "600.00", "700.00"]));
    expect(unclear(p)).toEqual([2, 3, 4]);
  });

  it("IMP-05@poc FR 6: a chain read in the debt basis proves the signs of a credit card", () => {
    const p = parse(
      [
        "Date,Description,Type,Amount,Balance",
        `${day(0)},SHOP A,Credit,-20.00,520.00`,
        `${day(1)},SHOP B,Credit,-35.50,555.50`,
        `${day(2)},SHOP C,Credit,-14.50,570.00`,
        `${day(3)},PAYMENT,Debit,300.00,270.00`,
      ],
      account("credit-card"),
    );
    expect(amounts(p)).toEqual(["-20.00", "-35.50", "-14.50", "300.00"]);
    expect(p.checks.cardDebt).toEqual({ status: "inverted" });
    expect(unclear(p)).toEqual([2]);
    expect(codes(p)).not.toContain("card-sign");
  });
});

describe("IMP-05@poc FR 6: a credit card's printed signs alone, most rows positive (#2292)", () => {
  const rows = (...values: readonly string[]) => [
    "date,title,amount",
    ...values.map((v, i) => `${day(i)},SAMPLE ${i},${v}`),
  ];
  const card = account("credit-card", "BRL");

  it("IMP-05@poc FR 6, AC5: purchases positive, payment negative — nothing confirmed, «знак картки»", () => {
    const p = parse(rows("23.45", "312.80", "-336.25"), card);
    expect(amounts(p)).toEqual(["23.45", "312.80", "-336.25"]);
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4]);
    expect(bases(p)).toEqual(["card", "card", "card"]);
    expect(unclear(p)).toEqual([]);
    expect(p.checks.flags).toContainEqual({
      code: "card-sign",
      severity: "review",
      positive: 2,
      negative: 1,
    });
  });

  it("IMP-05@poc FR 6: purchases negative, payment positive — read as before, without the flag", () => {
    const p = parse(rows("-23.45", "-312.80", "336.25"), card);
    expect(amounts(p)).toEqual(["-23.45", "-312.80", "336.25"]);
    expect(bases(p)).toEqual(["printed-both-signs", "printed-both-signs", "printed-both-signs"]);
    expect(codes(p)).not.toContain("card-sign");
  });

  it("IMP-05@poc FR 6: a zero takes no mark", () => {
    const p = parse(rows("23.45", "312.80", "0.00", "-336.25"), card);
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 5]);
  });

  it("IMP-05@poc FR 6: a tie, and a current account, stay as before", () => {
    for (const p of [
      parse(rows("23.45", "-23.45"), card),
      parse(rows("23.45", "312.80", "-336.25"), account("current", "BRL")),
    ]) {
      expect(new Set(bases(p))).toEqual(new Set(["printed-both-signs"]));
      expect(codes(p)).not.toContain("card-sign");
    }
  });

  it("IMP-05@poc FR 6: words that agree confirm their rows; «знак картки» stays while most positive rows are not", () => {
    const agreeing = parse(
      file(["Credit", "10.00"], ["Credit", "11.00"], ["Debit", "-5.00"]),
      account("credit-card"),
    );
    expect(agreeing.checks.signs.unconfirmed).toEqual([]);
    expect(codes(agreeing)).not.toContain("card-sign");
    // A refund agrees with its word; the purchases beside it do not.
    const refund = parse(
      file(["Debit", "20.00"], ["Debit", "30.00"], ["Credit", "4.00"], ["Credit", "-50.00"]),
      account("credit-card"),
    );
    expect(refund.checks.signs.unconfirmed).toEqual([2, 3, 5]);
    expect(codes(refund)).toContain("card-sign");
  });

  it("IMP-05@poc FR 6: «Card type» confirms no printed sign of a credit card", () => {
    const p = parse(
      table("Card type", [
        ["Credit", "23.45"],
        ["Credit", "312.80"],
        ["Debit", "-336.25"],
      ]),
      account("credit-card"),
    );
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4]);
    expect(codes(p)).toContain("card-sign");
  });
});

describe("IMP-05@poc FR 5: marks change no amount (read as on main)", () => {
  const semi = (header: string, rows: readonly string[], currency: string) =>
    parse([`Date;Type;Description;Amount;${header}`, ...rows], account("current", currency));

  it("IMP-05@poc FR 5, FR 7: TND «-1,234» with balances keeps three decimals and the printed signs", () => {
    const p = semi(
      "Balance",
      [
        `${day(0)};Credit;SAMPLE 0;-1,234;5598.766`,
        `${day(1)};Credit;SAMPLE 1;-203,343;5395.423`,
        `${day(2)};Debit;SAMPLE 2;633,942;6029.365`,
        `${day(3)};Credit;SAMPLE 3;-98,495;5930.870`,
      ],
      "TND",
    );
    expect(amounts(p)).toEqual(["-1.234", "-203.343", "633.942", "-98.495"]);
    // The first row has no balance before it.
    expect(unclear(p)).toEqual([2]);
    expect(codes(p)).toEqual([]);
  });

  it("IMP-05@poc FR 5, IMP-02@poc FR 5: EUR with a separate fee column keeps the printed signs", () => {
    const p = semi(
      "Fee;Balance",
      [
        `${day(0)};Credit;SAMPLE 0;-20.00;1.00;979.00`,
        `${day(1)};Credit;SAMPLE 1;-35.50;1.00;942.50`,
        `${day(2)};Debit;SAMPLE 2;300.00;1.00;1241.50`,
        `${day(3)};Credit;SAMPLE 3;-14.50;1.00;1226.00`,
      ],
      "EUR",
    );
    expect(amounts(p)).toEqual(["-20.00", "-35.50", "300.00", "-14.50"]);
    expect(unclear(p)).toEqual([2]);
    expect(codes(p)).toEqual([]);
  });
});
