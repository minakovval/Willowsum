// What the dictionary words change around the search (ENG-06@engine FR 2): they order, or make it more careful.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import type { DirectionCell } from "../direction/decide.ts";
import { signedAmount } from "../excel/signs.ts";
import { allowsDirectionMark, sideOfHeader, sideOfWord, standsInFormat } from "../direction/words.ts";
import { decideOwed, type OwedInput } from "../owed/decide.ts";
import { wordingOf } from "../table/totals.ts";
import { AMOUNTS, day, input, money, search, signed, statement } from "./fixtures.test-helper.ts";
import type { SearchResult } from "./search.ts";
import { readingsToShow } from "./variants.ts";

const HEAD = ["Date", "Description", "Amount", "Balance"];
const rows = statement(AMOUNTS.slice(0, 8));
const roles = (result: SearchResult) => result.columns.map((rule) => rule.value);
const withColumn = (header: string, cell: (i: number) => string, amountHeader = "Amount") => [
  ["Date", "Description", amountHeader, "Balance", header],
  ...rows.map((row, i) => [...row, cell(i)]),
];

describe("header words in the search", () => {
  it("ENG-06@engine FR 2: a column known as something else than money, or as a fee, stops the proof", () => {
    for (const header of ["Referenz", "Gebühr"]) {
      expect(search([["Date", "Description", header, "Balance"], ...rows]).amount).toBeNull();
    }
  });

  it("ENG-06@engine FR 2: an amount column named as something else too keeps its proof", () => {
    for (const header of ["Importe", "Umsatz", "Amount fee", "Buchungstext Betrag"]) {
      const result = search([["Date", "Description", header, "Balance"], ...rows]);
      expect({ header, amount: result.amount }).toEqual({ header, amount: 2 });
    }
  });

  it("ENG-06@engine FR 2: a column wrongly named a balance by a dictionary does not pass for one", () => {
    // Other money whose balance does not move: the chain of the amount does not tell of it.
    expect(search(withColumn("Qa", () => "")).amount).toBe(2);
    for (const header of ["Balance", "Kontostand", "Solde"]) {
      const inFirstRow = search(withColumn(header, (i) => (i === 0 ? "5,00" : "")));
      expect({ header, amount: inFirstRow.amount }).toEqual({ header, amount: null });
      const everywhere = search(withColumn(header, (i) => money(900 + i * i)));
      expect({ header, amount: everywhere.amount }).toEqual({ header, amount: null });
    }
  });

  it("ENG-06@engine FR 2: a balance only a dictionary names is still looked at for money in unchecked rows", () => {
    // A second figure that follows the amounts, and is not zero in a first row that moves no money.
    const still = statement([0, ...AMOUNTS.slice(0, 7)]);
    const file = [
      ["Date", "Description", "Amount", "Balance", "Kontostand"],
      ...still.map((row) => [...row, money(Math.round(Number(row[3]!.replace(",", "")) + 5000))]),
    ];
    expect(search(file).amount).toBeNull();
  });

  it("ENG-06@engine FR 2: of the text columns only the one that describes is shown as the description", () => {
    const file = [
      ["Date", "IBAN", "Status", "Payee", "Verwendungszweck", "Qa", "Amount", "Balance"],
      ...rows.map(([date, text, amount, balance], i) => [
        date!,
        `XX0000 ${i}`,
        "booked",
        `Person ${i}`,
        text!,
        `note ${i}`,
        amount!,
        balance!,
      ]),
    ];
    expect(roles(search(file)).slice(1, 6)).toEqual([
      "account",
      "state",
      "unused",
      "description",
      "description",
    ]);
  });

  it("ENG-06@engine FR 2: one text column always stays the description", () => {
    const file = (headers: string[]) => [
      ["Date", ...headers, "Amount", "Balance"],
      ...rows.map(([date, , amount, balance], i) => [date!, `No ${i}`, `Person ${i}`, amount!, balance!]),
    ];
    expect(roles(search(file(["Reference", "Payee"]))).slice(1, 3)).toEqual(["unused", "description"]);
    expect(roles(search(file(["Reference", "IBAN"]))).slice(1, 3)).toEqual(["description", "account"]);
  });

  it("ENG-06@engine FR 2: a column named as the date is offered before one named as the value date", () => {
    const file = [
      ["Value date", "Buchungsdatum", "Description", "Amount", "Balance"],
      ...rows.map(([date, text, amount, balance], i) => [day(i + 1), date!, text!, amount!, balance!]),
    ];
    const field = search(file).open.find((open) => open.field === "primary-date");
    expect(field).toEqual({ field: "primary-date", variants: [1, 0] });
  });

  it("ENG-06@engine FR 2: a balance or a total line of the added words is no operation", () => {
    for (const text of ["Saldo contabilístico", "záróegyenleg", "Νέο υπόλοιπο"]) {
      expect({ text, wording: wordingOf(text) }).toEqual({ text, wording: "balance" });
    }
    for (const text of ["Total geral", "Celková suma", "Delsumma příjmy"]) {
      expect({ text, wording: wordingOf(text) }).toEqual({ text, wording: "total" });
    }
    for (const text of ["Sum", "Σύνολο", "Otto", "Pano", "Pagamentos Silva"]) {
      expect(["balance", "total"]).not.toContain(wordingOf(text));
    }
  });

  it("ENG-06@engine FR 2: added words say a side in a cell of types, and none stands beside a number", () => {
    expect([sideOfWord("Jóváírás"), sideOfWord("Πίστωση"), sideOfWord("uttag")]).toEqual(["in", "in", "out"]);
    expect([sideOfWord("Neutrálne"), allowsDirectionMark("neutrálne", "after")]).toEqual(["neutral", true]);
    expect([sideOfWord("Otto"), sideOfWord("Pano")]).toEqual([null, null]);
    for (const word of ["jóváírás", "uttag", "tulot"]) {
      expect([allowsDirectionMark(word, "after"), standsInFormat(word)]).toEqual([false, false]);
    }
  });

  it("ENG-06@engine FR 2: a number format takes no added word for a side", () => {
    for (const word of ["uttag", "jóváírás"]) {
      expect(signedAmount(`0.00 "${word}"`, new Decimal("5"))).toBeNull();
    }
  });

  it("ENG-06@engine FR 2: a header the direction words do not know takes its side from the dictionaries", () => {
    expect([sideOfHeader("Haben"), sideOfHeader("Soll"), sideOfHeader("Amount (-)")]).toEqual([
      "in",
      "out",
      "out",
    ]);
    expect(sideOfHeader("Debit/Credit")).toBeNull();
  });

  it("ENG-06@engine FR 2: a header word adds a sign that the balance is owed, and hides none", () => {
    // Every row fills the first column and raises the balance.
    let balance = new Decimal("300");
    const table = ["54.20", "12.00", "33.10", "7.45", "81.00", "19.99", "5.00"].map((amount) => {
      balance = balance.plus(amount);
      const value: DirectionCell = { value: new Decimal(amount), sign: null, word: null };
      return { cells: [value, null], type: null, balance };
    });
    const owed = (headers: string[]) => {
      const input: OwedInput = {
        rows: table,
        headers,
        opening: null,
        closing: null,
        headerContradicts: false,
        dateColumns: [[table.map((_, i) => `2026-03-0${i + 1}`)]],
        others: [],
        chosen: "money",
        lines: [],
        descriptions: table.map(() => null),
      };
      return decideOwed(input);
    };
    const unnamed = owed(["Qa", "Qb"]);
    expect(unnamed.signs).toContain("expense-rows-come-in");
    expect(owed(["Jóváírás", "Terhelés"]).signs).toContain("expense-rows-come-in");
    expect(owed(["Jóváírás", "Terhelés"]).balanceMeans).toEqual(unnamed.balanceMeans);
  });

  it("ENG-06@engine FR 2: rows a header adds to the expenses do not outvote the types", () => {
    // Three rows go out by the first column; two that the bank types as debits come in by the second.
    let balance = new Decimal("300");
    const cell = (text: string): DirectionCell => ({ value: new Decimal(text), sign: null, word: null });
    const table = ["-10", "-20", "-30", "40", "50"].map((change) => {
      balance = balance.plus(change);
      const out = change.startsWith("-");
      const cells = out ? [cell(change.slice(1)), null] : [null, cell(change)];
      return { cells, type: out ? null : "Debit", balance };
    });
    const signs = (headers: string[]) =>
      decideOwed({
        rows: table,
        headers,
        opening: null,
        closing: null,
        headerContradicts: false,
        dateColumns: [[table.map((_, i) => `2026-03-0${i + 1}`)]],
        others: [],
        chosen: "money",
        lines: [],
        descriptions: table.map(() => null),
      }).signs;
    expect(signs(["Qa", "Qb"])).toEqual(["expense-rows-come-in"]);
    expect(signs(["Terhelés", "Jóváírás"])).toEqual(["expense-rows-come-in"]);
  });

  it("ENG-06@engine FR 2: a proven file reads the same under headers of other roles", () => {
    const truth = AMOUNTS.slice(0, 8).map((cents) => (cents / 100).toFixed(2));
    const result = search([["Valuta", "Saldo", "Haben", "Soll"], ...rows]);
    if (result.amount !== null) expect(result.amount).toBe(2);
    result.reading?.operations.forEach((operation, i) => {
      if (operation.amount !== null) expect(signed(result)[i]).toBe(truth[i]);
    });
    expect(search([HEAD, ...rows]).amount).toBe(2);
  });

  it("ENG-06@engine FR 2: a live pair turned by its headers is shown with the balance it adds up to", () => {
    let balance = 100_000;
    let decoy = 500_000;
    const file = [-1250, -300, 50_000, -4210].map((cents, i) => {
      balance += cents;
      decoy += 2 * cents;
      const pair = cents < 0 ? ["", money(-cents)] : [money(cents), ""];
      return [day(i), money(2 * cents), money(decoy), `Shop ${"ABCD"[i]}`, ...pair, money(balance)];
    });
    const head = ["Datum", "Qa", "Qb", "Text", "Gutschrift", "Lastschrift", "Saldo"];
    const shown = readingsToShow(input([head, ...file]));
    if (shown.kind !== "fields") throw new Error(shown.kind);
    const first = shown.fields.find((field) => field.field === "amount")!.variants[0]!;
    expect(first.answers.roles).toEqual({ amount: { out: 5, in: 4 }, balance: 6 });
    expect(first.because).toBe("balance-chain");
  });

  it("ENG-06@engine FR 2: a pair whose headers name one side twice is not turned", () => {
    let balance = 100_000;
    const file = [9945, 2316, 5000, 8566, -19_658, 100, -250].map((cents, i) => {
      balance += cents;
      const pair = cents < 0 ? [money(-cents), ""] : ["", money(cents)];
      return [day(i), `Shop ${i}`, ...pair, money(balance), i === 0 ? "4,94" : ""];
    });
    const head = ["Datum", "Text", "Paid in", "Credit", "Saldo", "Balance"];
    const shown = readingsToShow(input([head, ...file]));
    if (shown.kind !== "fields") throw new Error(shown.kind);
    const first = shown.fields.find((field) => field.field === "amount")!.variants[0]!;
    expect(first.answers.roles).toEqual({ amount: { out: 2, in: 3 }, balance: 4 });
  });
});
