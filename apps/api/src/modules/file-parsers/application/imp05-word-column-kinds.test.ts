import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseHistory } from "./parse-history.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@poc FR 5, FR 6, AC5: which column of words may outrank a printed sign, and the limits of the words and of the
 * balance chain (security review of #2332). Synthetic statements only.
 */
const parse = (lines: readonly string[], kind = "current", more: StatementOptions = {}) =>
  parseStatement(
    new TextEncoder().encode(lines.join("\n")),
    { delimiter: "," },
    { account: { currencies: ["CAD"], multiCurrency: false, kind }, ...more },
  );
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]!.amount);
const bases = (p: Parsed) => p.checks.signs.rows.map((r) => r.basis);
const day = (i: number) => `2026-10-${String(i + 1).padStart(2, "0")}`;
const table = (header: string, rows: readonly (readonly [string, string])[]) => [
  `Date,Description,${header},Amount`,
  ...rows.map(([word, amount], i) => `${day(i)},SAMPLE ${i},${word},${amount}`),
];
const CARD_PURCHASES = Array.from({ length: 9 }, (_, i) => ["Credit", `-${i + 10}.00`] as const);

describe("IMP-05@poc FR 5: words that name the card, not the direction, never invert a statement", () => {
  for (const kind of ["current", "credit-card"])
    for (const header of ["Card type", "Payment method", "Type"])
      it(`IMP-05@poc FR 5: ${kind}: «${header}» Credit/Debit beside right signs — amounts as printed`, () => {
        const rows = [...CARD_PURCHASES, ["Debit", "-5.00"], ["Debit", "900.00"]] as const;
        const p = parse(table(header, rows), kind);
        expect(amounts(p)).toEqual(rows.map(([, a]) => a));
      });

  for (const header of ["Card type", "Payment method"])
    it(`IMP-05@poc FR 5: «${header}» — every row against the words still inverts nothing`, () => {
      const rows = [...CARD_PURCHASES, ["Debit", "900.00"]] as const;
      const p = parse(table(header, rows));
      expect(amounts(p)).toEqual(rows.map(([, a]) => a));
    });

  it("IMP-05@poc FR 6, AC5: «Card type» confirms no printed sign of a credit card", () => {
    const p = parse(
      table("Card type", [
        ["Credit", "23.45"],
        ["Credit", "312.80"],
        ["Debit", "-336.25"],
      ]),
      "credit-card",
    );
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4]);
    expect(p.checks.flags.map((f) => f.code)).toContain("card-sign");
  });
});

describe("IMP-05@poc FR 5: limits of the words and of the balance chain", () => {
  it("IMP-05@poc FR 5: rows of zero are no links of the chain that keeps the printed signs", () => {
    const zeros = Array.from({ length: 16 }, (_, i) => `${day(i)},SAMPLE ${i},Debit,0.00,100.00`);
    const p = parse([
      "Date,Description,Type,Amount,Balance",
      ...zeros,
      `${day(17)},SAMPLE,Debit,10.00,90.00`,
      `${day(18)},SAMPLE,Credit,-5.00,95.00`,
    ]);
    expect(amounts(p).slice(-2)).toEqual(["-10.00", "5.00"]);
  });

  const mixed = (against: number, agree: number) =>
    table("Type", [
      ...Array.from({ length: against - 1 }, () => ["Debit", "10.00"] as const),
      ["Credit", "-7.00"],
      ...Array.from({ length: agree }, () => ["Debit", "-3.00"] as const),
    ]);

  it("IMP-05@poc FR 5: exactly four fifths against the printed signs — the words; one row less — as printed", () => {
    expect(parse(mixed(8, 2)).analysis.sign!.chosen.value).toBe("indicator");
    expect(parse(mixed(7, 2)).analysis.sign!.chosen.value).toBe("as-printed");
  });

  it("IMP-05@poc FR 5: rows of zero do not count in the four fifths", () => {
    const lines = mixed(4, 1);
    const zeros = Array.from({ length: 10 }, (_, i) => `${day(i + 10)},ZERO ${i},Credit,0.00`);
    const p = parse([...lines, ...zeros]);
    expect(p.analysis.sign!.chosen.value).toBe("indicator");
    expect(p.events.events.slice(-10).every((e) => e.legs[0]!.amount === "0.00")).toBe(true);
  });

  const chain = (balances: readonly string[]) => [
    "Date,Type,Amount,Balance",
    ...(
      [
        ["Debit", "10.00"],
        ["Debit", "20.00"],
        ["Credit", "-5.00"],
        ["Debit", "7.00"],
        ["Debit", "8.00"],
        ["Debit", "9.00"],
      ] as const
    ).map(([w, a], i) => `${day(i)},${w},${a},${balances[i]}`),
  ];

  it("IMP-05@poc FR 5: the chain keeps the printed signs from four fifths of its links", () => {
    const four = parse(chain(["110.00", "130.00", "125.00", "132.00", "140.00", "777.00"]));
    expect(four.analysis.sign!.chosen.value).toBe("as-printed");
    const three = parse(chain(["110.00", "130.00", "125.00", "132.00", "666.00", "777.00"]));
    expect(three.analysis.sign!.chosen.value).toBe("indicator");
  });

  it("IMP-05@poc FR 5: one link of the balance is no chain — the words", () => {
    const p = parse(
      chain(["110.00", "130.00"])
        .slice(0, 3)
        .concat(`${day(5)},Credit,-5.00,`),
    );
    expect(p.analysis.sign!.chosen.value).toBe("indicator");
  });

  it("IMP-05@poc FR 6: a word against the printed sign of a credit card confirms no row", () => {
    const p = parse(
      table("Type", [
        ["Credit", "10.00"],
        ["Credit", "11.00"],
        ["Debit", "12.00"],
        ["Debit", "-5.00"],
      ]),
      "credit-card",
    );
    expect(bases(p)).toEqual(["printed-both-signs", "printed-both-signs", "card", "printed-both-signs"]);
  });

  it("IMP-05@poc FR 5: rows without a word count in the four fifths — too many of them keep the printed signs", () => {
    const blank = Array.from({ length: 3 }, (_, i) => `${day(i + 10)},BLANK ${i},,4.00`);
    const p = parse([...mixed(4, 1), ...blank]);
    expect(p.analysis.sign!.chosen.value).toBe("as-printed");
    expect(amounts(p).slice(-3)).toEqual(["4.00", "4.00", "4.00"]);
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4, 5]);
  });

  const KEPT = table("Type", [
    ["Debit", "-10.00"],
    ["Debit", "-11.00"],
    ["Credit", "12.00"],
    ["Debit", "13.00"],
    ["Credit", "0.00"],
    ["Debit", "0.00"],
    ["", "-4.00"],
    ["", "5.00"],
  ]);

  it("IMP-05@poc FR 5: printed signs kept — only the row its word denies is flagged, not a zero nor an empty word", () => {
    const p = parse(KEPT);
    expect(p.events.events.filter((e) => e.flags.includes("sign-unclear")).map((e) => e.row)).toEqual([5]);
  });

  it("IMP-05@poc FR 5: the person's own choice «as printed» of a history file takes no flag by the words", () => {
    const flagged = (sign?: "as-printed") =>
      parseHistory(new TextEncoder().encode(KEPT.join("\n")), {}, sign ? { sign } : {}).rows.filter((r) =>
        r.flags.includes("sign-unclear"),
      ).length;
    expect(flagged()).toBe(1);
    expect(flagged("as-printed")).toBe(0);
  });

  it("IMP-05@poc FR 6: a credit card's row without a word is not confirmed by the words of the other rows", () => {
    const p = parse(
      table("Type", [
        ["Credit", "10.00"],
        ["Credit", "11.00"],
        ["", "12.00"],
        ["Debit", "-5.00"],
      ]),
      "credit-card",
    );
    expect(p.checks.signs.unconfirmed).toEqual([4]);
  });
});

describe("IMP-05@poc FR 5: one-letter marks against the printed signs", () => {
  const marks = (out: string, inflow: string) =>
    table("Type", [
      [out, "128.75"],
      [out, "46.09"],
      [inflow, "-300.00"],
    ]);

  for (const kind of ["current", "credit-card"])
    it(`IMP-05@poc FR 5: ${kind}: C and D that deny the printed signs — amounts as printed, rows not confirmed`, () => {
      const p = parse(marks("D", "C"), kind);
      expect(amounts(p)).toEqual(["128.75", "46.09", "-300.00"]);
      expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4]);
    });

  it("IMP-05@poc FR 5: two-letter DR and CR still give the signs", () => {
    const p = parse(marks("DR", "CR"));
    expect(amounts(p)).toEqual(["-128.75", "-46.09", "300.00"]);
    expect(p.checks.signs.unconfirmed).toEqual([]);
  });

  it("IMP-05@poc FR 5: C and D beside amounts without a sign are read by the marks, as before", () => {
    const p = parse(
      table("Type", [
        ["D", "10.00"],
        ["C", "12.00"],
      ]),
    );
    expect(amounts(p)).toEqual(["-10.00", "12.00"]);
  });
});

describe("IMP-05@poc FR 5: a «Card type» column beside a balance chain that holds", () => {
  it("IMP-05@poc FR 5: the printed signs stay and the chain confirms them, no false checksum mismatch", () => {
    const p = parse([
      "Date,Card type,Amount,Balance",
      `${day(0)},Credit,-10.00,90.00`,
      `${day(1)},Credit,-20.00,70.00`,
      `${day(2)},Debit,5.00,75.00`,
    ]);
    expect(amounts(p)).toEqual(["-10.00", "-20.00", "5.00"]);
    expect(p.checks.signs.unconfirmed).toEqual([]);
    expect(p.checks.flags.map((f) => f.code)).not.toContain("checksum-mismatch");
  });
});

describe("IMP-05@poc FR 5, FR 6: a chain the debt basis verifies outranks the words", () => {
  // A positive balance is debt: a purchase printed negative raises it, a payment printed positive lowers it.
  const DEBT = [
    "Date,Description,Type,Amount,Balance",
    `${day(0)},SHOP A,Credit,-20.00,520.00`,
    `${day(1)},SHOP B,Credit,-35.50,555.50`,
    `${day(2)},SHOP C,Credit,-14.50,570.00`,
    `${day(3)},PAYMENT,Debit,300.00,270.00`,
  ];
  for (const kind of ["credit-card", "loan"])
    it(`IMP-05@poc FR 5, FR 6: ${kind}: the printed signs stay, the debt is inverted, no flag`, () => {
      const p = parse(DEBT, kind);
      expect(amounts(p)).toEqual(["-20.00", "-35.50", "-14.50", "300.00"]);
      expect(p.events.events.map((e) => e.balance)).toEqual(["-520.00", "-555.50", "-570.00", "-270.00"]);
      expect(p.checks.cardDebt).toEqual({ status: "inverted" });
      expect(p.checks.signs.unconfirmed).toEqual([]);
      expect(p.checks.flags).toEqual([]);
    });

  it("IMP-05@poc FR 5, FR 6: a card whose debt grows with a positive «Debit» is still read by the words", () => {
    const p = parse(
      [
        "Date,Description,Type,Amount,Balance",
        `${day(0)},SHOP A,Debit,20.00,520.00`,
        `${day(1)},SHOP B,Debit,35.50,555.50`,
        `${day(2)},PAYMENT,Credit,-300.00,255.50`,
      ],
      "credit-card",
    );
    expect(amounts(p)).toEqual(["-20.00", "-35.50", "300.00"]);
    expect(p.checks.cardDebt).toEqual({ status: "inverted" });
    expect(p.checks.signs.unconfirmed).toEqual([]);
  });
});

describe("IMP-05@poc FR 5: every condition of the words is needed on its own", () => {
  it("IMP-05@poc FR 5: «Credit» half with its sign, half against — as printed, though «Debit» is all against", () => {
    const rows = [
      ...Array.from({ length: 8 }, () => ["Debit", "10.00"] as const),
      ["Credit", "-7.00"],
      ["Credit", "7.00"],
    ] as const;
    expect(amounts(parse(table("Type", rows)))).toEqual(rows.map(([, a]) => a));
  });

  it("IMP-05@poc FR 5: C and D with a row without a mark — still one-letter marks, as printed", () => {
    const rows = [
      ...Array.from({ length: 5 }, () => ["D", "10.00"] as const),
      ["C", "-7.00"],
      ["", "4.00"],
    ] as const;
    expect(amounts(parse(table("Type", rows)))).toEqual(rows.map(([, a]) => a));
  });

  it("IMP-05@poc FR 5: one letter beside a two-letter word («D» and «CR») gives the signs", () => {
    const rows = [
      ["D", "10.00"],
      ["D", "12.00"],
      ["CR", "-7.00"],
    ] as const;
    expect(amounts(parse(table("Type", rows)))).toEqual(["-10.00", "-12.00", "7.00"]);
  });

  const UNORDERED = [
    "Date,Type,Amount,Balance",
    `${day(0)},Debit,10.00,115.00`,
    `${day(0)},Debit,5.00,105.00`,
    `${day(0)},Credit,-3.00,112.00`,
    `${day(1)},Debit,1.00,113.00`,
    `${day(2)},Credit,-2.00,111.00`,
  ];
  it("IMP-05@poc FR 5: a recipe's sign «auto» leaves the chain first, and the analysis says «as printed»", () => {
    const p = parse(UNORDERED, "current", { rules: { sign: { mode: "auto" } } });
    expect(amounts(p)).toEqual(["10.00", "5.00", "-3.00", "1.00", "-2.00"]);
    expect(p.analysis.sign!.chosen.value).toBe("as-printed");
    expect(bases(p)).not.toContain("direction-word");
  });

  it("IMP-05@poc FR 5: a recipe that sets the sign by the words is not overruled by the second reading", () => {
    const p = parse(UNORDERED, "current", { rules: { sign: { mode: "indicator", column: 2 } } });
    expect(amounts(p)).toEqual(["-10.00", "-5.00", "3.00", "-1.00", "2.00"]);
  });
});
