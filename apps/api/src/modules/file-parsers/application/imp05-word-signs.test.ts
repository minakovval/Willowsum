import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@poc FR 5, FR 6: the printed sign is not trusted against the direction words (#2291) and a credit card's printed
 * signs alone confirm nothing when most rows are positive (#2292). Synthetic statements only.
 */
const enc = (s: string) => new TextEncoder().encode(s);
const parse = (lines: readonly string[], statement: StatementOptions = {}) =>
  parseStatement(enc(lines.join("\n")), { delimiter: "," }, statement);
const account = (kind: string): StatementOptions => ({
  account: { currencies: ["CAD"], multiCurrency: false, kind },
});
const KINDS = ["current", "credit-card"] as const;
type Parsed = ReturnType<typeof parse>;
const amounts = (p: Parsed) => p.events.events.map((e) => e.legs[0]!.amount);
const unclear = (p: Parsed) =>
  p.events.events.filter((e) => e.flags.includes("sign-unclear")).map((e) => e.row);
const bases = (p: Parsed) => p.checks.signs.rows.map((r) => r.basis);
const codes = (p: Parsed) => p.checks.flags.map((f) => f.code);

const HEADER = "Date,Description,Status,Type of Transaction,Amount";
const file = (...rows: readonly (readonly [string, string])[]) => [
  HEADER,
  ...rows.map(([word, amount], i) => `10/${16 - (i % 16)}/2026,SAMPLE ${i},posted,${word},${amount}`),
];
const OPPOSITE = file(["Debit", "128.75"], ["Debit", "46.09"], ["Credit", "-300.00"]);
const BOTH_POSITIVE = file(["Debit", "128.75"], ["Debit", "46.09"], ["Credit", "300.00"]);
const DEBIT_ONLY = file(["Debit", "128.75"], ["Debit", "46.09"]);

describe("IMP-05@poc FR 5: direction words that contradict the printed signs (#2291)", () => {
  for (const kind of KINDS) {
    it(`IMP-05@poc FR 5: ${kind}: Debit positive, Credit negative — the words give the signs`, () => {
      const p = parse(OPPOSITE, account(kind));
      expect(amounts(p)).toEqual(["-128.75", "-46.09", "300.00"]);
      expect(bases(p)).toEqual(["direction-word", "direction-word", "direction-word"]);
      expect(unclear(p)).toEqual([]);
      expect(p.analysis.sign!.evidence.map((e) => e.code)).toEqual(["negative-amounts", "indicator-column"]);
      expect(p.analysis.sign!.chosen.examples.map((e) => e.reads)).toEqual(["-128.75", "-46.09", "300.00"]);
      expect(p.analysis.sign!.alternatives.map((a) => a.value)).toEqual(["as-printed"]);
      expect(codes(p)).not.toContain("card-sign");
    });

    it(`IMP-05@poc FR 5: ${kind}: Debit and Credit both positive — read by the words, as before`, () => {
      const p = parse(BOTH_POSITIVE, account(kind));
      expect(amounts(p)).toEqual(["-128.75", "-46.09", "300.00"]);
      expect(bases(p)).toEqual(["direction-word", "direction-word", "direction-word"]);
      expect(p.analysis.sign!.evidence.map((e) => e.code)).toEqual(["indicator-column"]);
    });

    it(`IMP-05@poc FR 5: ${kind}: only Debit, all positive — «знак не підтверджено», as before`, () => {
      const p = parse(DEBIT_ONLY, account(kind));
      expect(amounts(p)).toEqual(["128.75", "46.09"]);
      expect(p.checks.signs.rows.every((r) => !r.confirmed)).toBe(true);
    });

    it(`IMP-05@poc FR 5: ${kind}: a row against the words' reading is not confirmed (a reversal, an unknown word)`, () => {
      const p = parse(
        file(
          ["Debit", "10.00"],
          ["Debit", "11.00"],
          ["Debit", "12.00"],
          ["Credit", "-13.00"],
          ["Debit", "-20.00"],
        ),
        account(kind),
      );
      expect(amounts(p)).toEqual(["-10.00", "-11.00", "-12.00", "13.00", "-20.00"]);
      expect(unclear(p)).toEqual([6]);
      expect(p.checks.signs.unconfirmed).toEqual([6]);
    });

    it(`IMP-05@poc FR 5: ${kind}: fewer than four fifths contradict — printed signs kept, those rows not confirmed`, () => {
      const p = parse(
        file(["Debit", "-10.00"], ["Debit", "-11.00"], ["Credit", "12.00"], ["Debit", "13.00"]),
        account(kind),
      );
      expect(amounts(p)).toEqual(["-10.00", "-11.00", "12.00", "13.00"]);
      expect(p.analysis.sign!.chosen.value).toBe("as-printed");
      expect(unclear(p)).toEqual([5]);
      expect(p.checks.signs.unconfirmed).toContain(5);
    });
  }

  for (const kind of KINDS) {
    it(`IMP-05@poc FR 5: ${kind}: a payment-method column (Credit and Debit purchases both negative) never flips the signs`, () => {
      const purchases = Array.from({ length: 9 }, (_, i) => ["Credit", `-${10 + i}.50`] as const);
      const p = parse(file(...purchases, ["Debit", "-7.10"]), account(kind));
      expect(amounts(p)).toEqual([...purchases.map(([, a]) => a), "-7.10"]);
      expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10]);
    });

    it(`IMP-05@poc FR 5: ${kind}: a column with a word on a few rows only never flips the rows without one`, () => {
      const plain = Array.from({ length: 12 }, (_, i) => ["", `-${10 + i}.50`] as const);
      const p = parse(file(...plain, ["Debit", "5.00"], ["Credit", "-6.00"], ["", "900.00"]), account(kind));
      expect(amounts(p)).toEqual([...plain.map(([, a]) => a), "5.00", "-6.00", "900.00"]);
      expect(p.checks.signs.unconfirmed).toEqual([14, 15]);
    });
  }

  it("IMP-05@poc FR 5: words that agree with the printed signs leave the reading as it was", () => {
    const p = parse(file(["Debit", "-10.00"], ["Credit", "12.00"]), account("current"));
    expect(amounts(p)).toEqual(["-10.00", "12.00"]);
    expect(p.analysis.sign!.evidence.map((e) => e.code)).toEqual(["negative-amounts"]);
    expect(bases(p)).toEqual(["printed-both-signs", "printed-both-signs"]);
    expect(unclear(p)).toEqual([]);
  });

  // 1000 rows, both words among them.
  const many = (debit: string, credit: string) =>
    Array.from({ length: 1000 }, (_, i) =>
      i % 2 === 0 ? (["Debit", debit] as const) : (["Credit", credit] as const),
    );

  it("IMP-05@poc FR 5: a contradiction after the sampled rows is not confirmed", () => {
    const p = parse(
      file(...many("-1.00", "1.00"), ["Credit", "2.00"], ["Debit", "3.00"]),
      account("current"),
    );
    expect(amounts(p).slice(-2)).toEqual(["2.00", "3.00"]);
    expect(unclear(p)).toEqual([1003]);
  });

  it("IMP-05@poc FR 5: a row after the sampled rows that the words' reading does not explain is not confirmed", () => {
    const p = parse(
      file(...many("1.00", "-1.00"), ["Credit", "-2.00"], ["Debit", "-3.00"]),
      account("current"),
    );
    expect(amounts(p).slice(-2)).toEqual(["2.00", "-3.00"]);
    expect(unclear(p)).toEqual([1003]);
  });

  const chained = (balances: readonly string[]) => [
    "Date,Type,Amount,Balance",
    ...[
      ["Debit", "10.00"],
      ["Debit", "20.00"],
      ["Credit", "-5.00"],
    ].map(([w, a], i) => `2026-10-0${i + 1},${w},${a},${balances[i]}`),
  ];

  it("IMP-05@poc FR 5: a current account whose balance chain holds as printed keeps the printed signs", () => {
    const p = parse(chained(["110.00", "130.00", "125.00"]), account("current"));
    expect(amounts(p)).toEqual(["10.00", "20.00", "-5.00"]);
    // The first row has no balance before it: the chain confirms the next ones.
    expect(bases(p)).toEqual(["printed-both-signs", "balance-chain", "balance-chain"]);
    expect(p.analysis.sign!.evidence.map((e) => e.code)).toEqual(["negative-amounts"]);
    expect(unclear(p)).toEqual([]);
  });

  it("IMP-05@poc FR 5: a verified chain outranks the words also when a day is printed out of order", () => {
    const p = parse(
      [
        "Date,Type,Amount,Balance",
        "2026-10-01,Debit,10.00,115.00",
        "2026-10-01,Debit,5.00,105.00",
        "2026-10-01,Credit,-3.00,112.00",
        "2026-10-02,Debit,1.00,113.00",
        "2026-10-03,Credit,-2.00,111.00",
      ],
      account("current"),
    );
    expect(amounts(p)).toEqual(["10.00", "5.00", "-3.00", "1.00", "-2.00"]);
    expect(codes(p)).not.toContain("checksum-mismatch");
  });

  it("IMP-05@poc FR 5: newest row first is a chain too", () => {
    const [header, ...rows] = chained(["110.00", "130.00", "125.00"]);
    const p = parse([header!, ...rows.reverse()], account("current"));
    expect(amounts(p)).toEqual(["-5.00", "20.00", "10.00"]);
  });

  it("IMP-05@poc FR 5: a credit card whose negative balance chain holds as printed keeps the printed signs", () => {
    const p = parse(chained(["-90.00", "-70.00", "-75.00"]), account("credit-card"));
    expect(amounts(p)).toEqual(["10.00", "20.00", "-5.00"]);
    expect(bases(p)).toEqual(["card", "balance-chain", "balance-chain"]);
  });

  it("IMP-05@poc FR 6: a credit card's positive balance is debt — its chain as printed does not outrank the words", () => {
    const p = parse(chained(["110.00", "130.00", "125.00"]), account("credit-card"));
    expect(amounts(p)).toEqual(["-10.00", "-20.00", "5.00"]);
    expect(p.checks.cardDebt).toEqual({ status: "inverted" });
    expect(bases(p)).toEqual(["direction-word", "balance-chain", "balance-chain"]);
  });

  it("IMP-05@poc FR 5: a recipe that sets the sign itself wins over the words", () => {
    for (const mode of ["as-printed", "invert"] as const) {
      const p = parse(OPPOSITE, {
        ...account("current"),
        rules: { schemaVersion: 1, sign: { mode } } as never,
      });
      expect(amounts(p)).toEqual(
        mode === "invert" ? ["-128.75", "-46.09", "300.00"] : ["128.75", "46.09", "-300.00"],
      );
      expect(unclear(p)).toEqual([]);
    }
  });
});

describe("IMP-05@poc FR 6: a credit card's printed signs alone, most rows positive (#2292)", () => {
  const rows = (...values: readonly string[]) => [
    "date,title,amount",
    ...values.map((v, i) => `2026-10-${String(i + 1).padStart(2, "0")},SAMPLE ${i},${v}`),
  ];

  it("IMP-05@poc FR 6: purchases positive, payment negative — nothing confirmed, «знак картки» with the counts", () => {
    const p = parse(rows("23.45", "312.80", "-336.25"), account("credit-card"));
    expect(amounts(p)).toEqual(["23.45", "312.80", "-336.25"]);
    expect(p.checks.signs.unconfirmed).toEqual([2, 3, 4]);
    expect(bases(p)).toEqual(["card", "card", "card"]);
    expect(p.checks.flags).toContainEqual({
      code: "card-sign",
      severity: "review",
      positive: 2,
      negative: 1,
    });
  });

  it("IMP-05@poc FR 6: purchases negative, payment positive — read as before, without the flag", () => {
    const p = parse(rows("-23.45", "-312.80", "336.25"), account("credit-card"));
    expect(bases(p)).toEqual(["printed-both-signs", "printed-both-signs", "printed-both-signs"]);
    expect(codes(p)).not.toContain("card-sign");
  });

  it("IMP-05@poc FR 6: a tie, and a current account, stay as before", () => {
    for (const p of [
      parse(rows("23.45", "-23.45"), account("credit-card")),
      parse(rows("23.45", "312.80", "-336.25"), account("current")),
    ]) {
      expect(new Set(bases(p))).toEqual(new Set(["printed-both-signs"]));
      expect(codes(p)).not.toContain("card-sign");
    }
  });

  it("IMP-05@poc FR 6: direction words that agree with the printed signs still confirm them", () => {
    const p = parse(
      file(["Credit", "10.00"], ["Credit", "11.00"], ["Debit", "-5.00"]),
      account("credit-card"),
    );
    expect(bases(p)).toEqual(["printed-both-signs", "printed-both-signs", "printed-both-signs"]);
    expect(codes(p)).not.toContain("card-sign");
  });
});
