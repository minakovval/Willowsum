import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/** Reviewer's cases: the currency a row or its table prints for the card is never replaced. Everything is invented. */
const UAH: StatementOptions = { account: { currencies: ["UAH"], multiCurrency: false } } as StatementOptions;
const parse = (head: string, rows: readonly string[], options: StatementOptions = {}) =>
  parseStatement(
    new TextEncoder().encode(
      [head, ...rows.map((r, i) => `2026-03-0${i + 1},Shop ${i},${r}`)].join("\n") + "\n",
    ),
    {},
    options,
  );
const read = (p: ReturnType<typeof parse>) =>
  p.events.events.map((e) => (e.legs[0] ? [e.legs[0].amount, e.legs[0].currency] : null));
const CARD = "Дата,Опис,Сума в валюті картки,Валюта картки,Сума в валюті операції,Валюта операції";

describe("IMP-02@main-flows FR 1: the card's currency printed on the row stays the row's", () => {
  it("IMP-02@main-flows FR 1: two card currencies and one empty cell — three equal rows do not relabel the others", () => {
    const p = parse(CARD, [
      "-40.00,UAH,-40.00,UAH",
      "-50.00,UAH,-50.00,UAH",
      "-60.00,UAH,-60.00,UAH",
      "-10.00,EUR,-11.00,USD",
      "-12.00,EUR,-13.00,USD",
      "-70.00,,-1.70,USD",
    ]);
    expect(read(p).map((l) => l![1])).toEqual(["UAH", "UAH", "UAH", "EUR", "EUR", null]);
    expect(p.events.events[5]!.flags).toContain("currency-missing");
  });

  it("IMP-02@main-flows FR 1: the caller's account does not replace a printed currency", () => {
    const p = parse(CARD, ["-40.00,EUR,-44.00,USD", "-50.00,EUR,-55.00,USD", "-60.00,,-66.00,USD"], UAH);
    expect(read(p).map((l) => l![1])).toEqual(["EUR", "EUR", null]);
    expect(p.events.events[0]!.flags).toContain("currency-not-in-account");
    expect(p.events.events[2]!.flags).toContain("currency-missing");
  });

  it("IMP-02@main-flows FR 1: a sparse column in another currency than the caller's account leaves it unknown", () => {
    const p = parse(
      CARD,
      ["-40.00,EUR,-44.00,USD", "-50.00,,-55.00,USD", "-60.00,,-66.00,USD", "-61.00,,-67.00,USD"],
      UAH,
    );
    expect(read(p).map((l) => l![1])).toEqual([null, null, null, null]);
    expect(p.events.events.every((e) => e.flags.includes("currency-missing"))).toBe(true);
  });

  it.each([
    ["$", "currency-ambiguous"],
    ["RUR", "currency-unknown"],
  ])(
    "IMP-02@main-flows FR 1: a mark that names no single currency is asked, not the account's — %s",
    (mark, flag) => {
      const p = parse(CARD, [`-40.00,${mark},-36.00,EUR`, `-50.00,${mark},-45.00,EUR`], UAH);
      expect(p.events.events.map((e) => [e.currency, e.flags.includes(flag as never)])).toEqual([
        [null, true],
        [null, true],
      ]);
    },
  );

  it("IMP-02@main-flows FR 1: one unknown mark among an account's rows is not covered by its equal rows", () => {
    const p = parse(CARD.replace("Опис,", "Опис,Source,"), [
      "One,-41.00,UAH,-41.00,UAH",
      "One,-42.00,UAH,-42.00,UAH",
      "One,-43.00,UAH,-43.00,UAH",
      "One,-10.00,RUR,-11.00,USD",
    ]);
    expect(p.events.events[3]!.currency).toBeNull();
    expect(p.events.events[3]!.flags).toContain("currency-unknown");
  });

  it.each([
    ["no account", {}],
    [
      "an account in another currency",
      { account: { currencies: ["EUR"], multiCurrency: false } } as StatementOptions,
    ],
  ])("IMP-02@main-flows FR 1: the currency printed with the card amount is the row's — %s", (_, options) => {
    const p = parse(
      "Date,Description,Card amount,Original amount,Original currency",
      ["-40.00 UAH,-40.00,UAH", "-50.00 UAH,-50.00,UAH", "-60.00 UAH,-60.00,UAH", "-7.00 PLN,-8.00,USD"],
      options,
    );
    expect(read(p).map((l) => l![1])).toEqual(["UAH", "UAH", "UAH", "PLN"]);
  });

  it("IMP-06@main-flows FR 1: a row without a card amount that prints its card currency is not read in the operation's", () => {
    const p = parse(CARD, [
      "-40.00,UAH,-40.00,UAH",
      "-60.00,EUR,-60.00,EUR",
      ",UAH,-5.00,USD",
      ",EUR,-6.00,EUR",
      "-9.00,EUR,-9.00,EUR",
      "-8.00,EUR,-8.00,EUR",
    ]);
    expect(read(p).slice(2, 4)).toEqual([null, ["-6.00", "EUR"]]);
    expect(p.events.events[2]!.flags).toContain("amount-unreadable");
  });

  it("IMP-06@main-flows FR 1: operations that are never negative do not make an unread expense an income", () => {
    const p = parse("Date,Description,Card amount (UAH),Original amount,Original currency", [
      "-20.00,,",
      "900.00,900.00,UAH",
      ",5.00,UAH",
    ]);
    expect(read(p)).toEqual([["-20.00", "UAH"], ["900.00", "UAH"], null]);
  });
});

describe("IMP-02@main-flows FR 1: the account's currency column after the operation's", () => {
  it.each(
    ["Foreign", "Operation", "Txn", "Transaction", "Original"].flatMap((of) =>
      ["Card", "Account", "Billing"]
        .map((own) => [of, own, `${own} currency`])
        .concat([[of, "Card", "Settlement currency"]]),
    ),
  )("IMP-02@main-flows FR 1: «%s amount» first, then «%s amount» and «%s»", (of, own, currency) => {
    const p = parse(
      `Date,Description,${of} amount,${of} currency,${own} amount,${currency}`,
      ["-44.00,USD,-40.00,EUR", "-55.00,USD,-50.00,EUR", "-66.00,USD,-60.00,EUR"],
      UAH,
    );
    expect(read(p)).toEqual([
      ["-40.00", "EUR"],
      ["-50.00", "EUR"],
      ["-60.00", "EUR"],
    ]);
    expect(p.events.events[0]!.original).toEqual({ amount: "-44.00", currency: "USD" });
  });

  it("IMP-02@main-flows FR 1: a bare «Валюта» of the operation does not hide «Валюта картки»", () => {
    const p = parse(
      "Дата,Опис,Сума в валюті операції,Валюта,Сума в валюті картки,Валюта картки",
      ["-44.00,USD,-40.00,EUR", "-55.00,USD,-50.00,EUR"],
      UAH,
    );
    expect(read(p).map((l) => l![1])).toEqual(["EUR", "EUR"]);
  });
});
