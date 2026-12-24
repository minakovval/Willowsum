import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/** Security review of #2451: what the names of the amount columns say. Every name, sum and date is invented. */
const read = (header: string, rows: readonly string[], account: string) =>
  parseStatement(
    new TextEncoder().encode([`Date;Description;${header}`, ...rows].join("\n") + "\n"),
    {},
    { account: { currencies: [account], multiCurrency: false }, today: "2026-12-22" },
  ).events.events.map((e) => [e.legs[0]?.amount, e.currency]);
const one = (header: string, code: string) =>
  read(
    `${header};Currency`,
    [1, 2, 3].map((i) => `2026-10-0${i};shop ${i};-${i}.50;${code}`),
    code,
  ).map(([, currency]) => currency);

describe("IMP-02@PoC FR 9, FR 10: the currency in an amount's name (#2410, #2435)", () => {
  it("IMP-02@PoC FR 10: «Списано_USD» beside rows in CAD is asked", () => {
    expect(one("Списано_USD", "CAD")).toEqual([null, null, null]);
  });

  it("IMP-02@PoC FR 9: a code among other words names no currency", () => {
    expect(one("Amount TRY again", "CAD")).toEqual(["CAD", "CAD", "CAD"]);
  });

  it.each([
    ["Debit (UAH);Credit (UAH)", "EUR", "USD"],
    ["Debit (UAH);Credit (UAH)", "EUR", "EUR"],
  ])("IMP-02@PoC FR 9: «%s» beside «Transaction Currency» (%s, %s) stays in UAH", (h, a, b) => {
    expect(
      read(`${h};Transaction Currency`, [`2026-04-01;a;210.00;;${a}`, `2026-04-02;b;;50.00;${b}`], "UAH"),
    ).toEqual([
      ["-210.00", "UAH"],
      ["50.00", "UAH"],
    ]);
  });

  it("IMP-02@PoC FR 9: «Debit card;Credit card» beside «Transaction Currency» stays in UAH", () => {
    expect(
      read(
        "Debit card;Credit card;Transaction Currency",
        ["2026-04-01;a;210.00;;EUR", "2026-04-02;b;;50.00;USD"],
        "UAH",
      ),
    ).toEqual([
      ["-210.00", "UAH"],
      ["50.00", "UAH"],
    ]);
  });
});
