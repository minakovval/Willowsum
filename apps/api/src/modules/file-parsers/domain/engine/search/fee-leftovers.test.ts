// The fee cases that were silent (ENG-03 FR 8, ENG-06 FR 2 and FR 9, ENG-05 FR 3). All data invented.
import { describe, expect, it } from "vitest";

import { input, lines, search, signed } from "./fixtures.test-helper.ts";
import type { SearchInput, SearchResult, TableAnswers } from "./search.ts";

const file = (header: string, ...rows: string[]) =>
  lines(`Date; Payee; ${header}`, ...rows.map((row, i) => `${20 + i}.03.2026; Shop ${i}; ${row}`));
const answer = (
  cells: string[][],
  answers: Partial<TableAnswers> = {},
  more: Partial<SearchInput> = {},
): SearchResult =>
  search(cells, {
    ...more,
    answers: {
      table: input(cells).table.firstRecord,
      roles: { amount: 2, balance: null },
      direction: [{ field: "table", value: "as-marked" }],
      ...answers,
    },
  });
const unchecked = (result: SearchResult) =>
  result.reading!.operations.map((operation) => operation.marks.includes("fee-unchecked"));
const reportOf = (result: SearchResult, record: number) => result.report.find((row) => row.record === record);

describe("fee: a third column that agrees with no row", () => {
  const rows = ["-100,00; 2,90; -107,10", "-50,00; 1,00; -55,00", "-20,00;; -20,00"];

  it("ENG-03@engine, FR 8: gross, fee and a net that no equality explains mark the rows with a fee", () => {
    for (const feeIncluded of [true, false]) {
      const result = answer(file("Amount; Fee; Net", ...rows), { feeIncluded });
      expect(unchecked(result)).toEqual([true, true, false]);
      expect(result.money!.review).toBe(true);
    }
  });

  it.each(["Total (no VAT)", "Sum at rate", "Net at bank rate", "Net amount No", "Сума (курс НБУ)"])(
    "ENG-03@engine, FR 8: «%s» is a sum, whatever word of a rate or a number is in its name",
    (name) => {
      for (const feeIncluded of [true, false]) {
        const result = answer(file(`Amount; Fee; ${name}`, ...rows), { feeIncluded });
        expect(unchecked(result)).toEqual([true, true, false]);
        expect(result.money!.review).toBe(true);
      }
    },
  );

  it.each(["Exchange rate", "Rate USD", "Курс НБУ", "Card number"])(
    "ENG-03@engine, FR 8: «%s» is a rate or a number and no third column",
    (name) => {
      const cells = file(`Amount; Fee; ${name}`, "-100,00; 2,90; 7", "-50,00; 1,00; 3", "-20,00;; 9");
      expect(unchecked(answer(cells, { feeIncluded: false }))).toEqual([false, false, false]);
    },
  );

  it("ENG-03@engine, FR 8: a pair of columns with such a total is marked too", () => {
    const cells = file(
      "Debit; Credit; Fee; Total",
      "100,00;; 2,90; 107,10",
      ";50,00;;50,00",
      "20,00;;;20,00",
    );
    const result = answer(cells, { roles: { amount: { out: 2, in: 3 }, balance: null }, feeIncluded: false });
    expect(unchecked(result)).toEqual([true, false, false]);
  });

  it.each(["Rate", "Reference", "No"])(
    "ENG-03@engine, FR 8: «%s» beside the fee is no third column",
    (name) => {
      const cells = file(`Amount; Fee; ${name}`, "-100,00; 2,90; 7", "-50,00; 1,00; 3", "-20,00;; 9");
      expect(unchecked(answer(cells, { feeIncluded: false }))).toEqual([false, false, false]);
    },
  );

  it("ENG-03@engine, FR 8: an amount and a fee alone stay without the mark", () => {
    const result = answer(file("Amount; Fee", "-100,00; 2,90", "-50,00;"), { feeIncluded: false });
    expect(unchecked(result)).toEqual([false, false]);
    expect(result.money!.review).toBe(false);
  });
});

describe("fee: the currency of the amounts is not printed", () => {
  const cells = file("Amount; Fee (USD)", "-200,00; 3,50", "-50,00;", "-20,00;");

  it.each([
    ["no account", {}],
    ["an account in EUR", { chosenCurrency: "EUR" }],
    ["a line that says EUR", { chosenCurrency: "USD", lines: ["Account EUR"] }],
  ])("ENG-03@engine, FR 8: a fee in USD is not taken off with %s", (_, more) => {
    const result = answer(cells, {}, more);
    expect(signed(result)).toEqual(["-200.00", "-50.00", "-20.00"]);
    expect(unchecked(result)).toEqual([true, false, false]);
    expect(result.money!.review).toBe(true);
  });

  it.each([
    ["the chosen account", { chosenCurrency: "USD" }],
    ["a line above", { lines: ["Account USD"] }],
  ])("ENG-03@engine, FR 8: a fee in the currency of %s is taken off", (_, more) => {
    const result = answer(cells, { feeIncluded: false }, more);
    expect(signed(result)).toEqual(["-203.50", "-50.00", "-20.00"]);
    expect(unchecked(result)).toEqual([false, false, false]);
  });

  it.each([
    ["Rate USD", "1,08", "1,09"],
    ["Cashback (USD)", "", "0,50"],
    ["Limit USD", "", "1000,00"],
    ["Original currency", "USD", "USD"],
  ])("ENG-03@engine, FR 8: «%s» tells no currency of the amounts", (name, first, second) => {
    const own = file(`Amount; Fee (USD); ${name}`, `-200,00; 3,50; ${first}`, `-50,00;; ${second}`);
    const result = answer(own);
    expect(signed(result)).toEqual(["-200.00", "-50.00"]);
    expect(unchecked(result)).toEqual([true, false]);
    expect(result.money!.review).toBe(true);
  });

  it.each([
    ["Amount (USD); Fee (USD)", "-200,00; 3,50", "-50,00;"],
    ["Amount; Fee (USD); Currency", "-200,00; 3,50; USD", "-50,00;; USD"],
  ])("ENG-03@engine, FR 8: «%s» prints it, and the fee is taken off", (header, ...own) => {
    expect(signed(answer(file(header, ...own), { feeIncluded: false }))).toEqual(["-203.50", "-50.00"]);
  });

  it("ENG-03@engine, FR 8: two columns «Currency» that differ in a row leave the fee out", () => {
    const twins = file("Amount; Currency; Fee; Currency", "-200,00; EUR; 3,50; USD", "-50,00; EUR;;");
    const result = answer(twins);
    expect(signed(result)).toEqual(["-200.00", "-50.00"]);
    expect(unchecked(result)).toEqual([true, false]);
  });

  it("ENG-03@engine, FR 8: two columns «Currency» that agree leave the fee as it is", () => {
    const twins = file("Amount; Currency; Fee; Currency", "-200,00; EUR; 3,50; EUR", "-50,00; EUR;;");
    expect(signed(answer(twins, { feeIncluded: false }))).toEqual(["-203.50", "-50.00"]);
  });
});

describe("fee: joined names of the column", () => {
  it.each([
    "Bankgebühr",
    "Kontoführungsgebühr",
    "Transaktionsgebühren",
    "transactiekosten",
    "bankavgift",
    "pankkikulut",
  ])("ENG-06@engine FR 2: «%s» is the fee column", (name) => {
    const cells = file(`Amount; ${name}`, "-200,00; 3,50", "-50,00;", "-20,00;");
    expect(answer(cells).open.map((field) => field.field)).toContain("fee");
    expect(signed(answer(cells, { feeIncluded: false }))[0]).toBe("-203.50");
  });
});

describe("fee: a row of a fee alone", () => {
  it.each(["MCC; 5411; 5812; 5999", "Rate; 1,08; 1,09; 1,10"])(
    "ENG-03@engine, FR 8: beside %s it is marked to be looked at",
    (column) => {
      const [name, a, b, c] = column.split(";").map((part) => part.trim());
      const cells = file(`Amount; ${name}; Fee`, `-200,00; ${a}; 3,50`, `; ${b}; 5,00`, `-20,00; ${c};`);
      const result = answer(cells, { feeIncluded: false });
      expect(reportOf(result, 2)!.marks).toContain("fee-unchecked");
      expect(result.money!.review).toBe(true);
    },
  );

  it("ENG-06@engine FR 10: a securities row with a fee is not told as a count of papers alone", () => {
    const cells = file("Amount; Units; Fee", "-200,00; 3;", "; 5; 2,00", "; 1;", "-20,00; 1;");
    const result = answer(cells);
    expect(reportOf(result, 2)).toMatchObject({ reason: "securities-fee", marks: ["fee-unchecked"] });
    expect(reportOf(result, 3)).toMatchObject({ reason: "securities-quantity", marks: [] });
    expect(result.money!.review).toBe(true);
  });
});

describe("fee: a column that is not read", () => {
  it.each([
    "Comisión aplicada",
    "Opłata za przelew",
    "Commissione bancaria",
    "Poplatek za převod",
    "Bankgebühr",
  ])("ENG-03@engine, FR 8: text in «%s» marks its rows", (name) => {
    const cells = file(`Amount; ${name}`, "-200,00; 3,50 flat", "-50,00; 1,00 flat", "-20,00; 1,00 flat");
    const result = answer(cells);
    expect(unchecked(result)).toEqual([true, true, true]);
    expect(result.money!.review).toBe(true);
  });
});

describe("fee: guards that no other test holds", () => {
  it("ENG-03@engine, FR 8: of a pair the filled side is checked against the third column", () => {
    const cells = file(
      "Debit; Credit; Fee; Net",
      "100,00;; 2,90; 102,90",
      ";50,00; 1,00; 49,00",
      ";60,00; 1,00; 55,00",
    );
    const result = answer(cells, { roles: { amount: { out: 2, in: 3 }, balance: null }, feeIncluded: true });
    expect(unchecked(result)).toEqual([false, false, true]);
  });

  it("ENG-03@engine, FR 8: the answered currency allows a fee in it", () => {
    const cells = file("Amount; Fee (USD)", "-200,00; 3,50", "-50,00;");
    const currency = { kind: "one", code: "USD" } as const;
    const result = answer(cells, { currency, feeIncluded: false });
    expect(signed(result)).toEqual(["-203.50", "-50.00"]);
    expect(unchecked(result)).toEqual([false, false]);
  });

  it("ENG-03@engine, FR 8: other money that is not read marks the rows with a fee", () => {
    const cells = file(
      "Amount; Fee; Net",
      "-100,00; 2,90; 107,10 net",
      "-50,00; 1,00; 55,00 net",
      "-20,00;; 20,00 net",
    );
    expect(unchecked(answer(cells, { feeIncluded: false }))).toEqual([true, true, false]);
  });

  it("ENG-03@engine, FR 8: a row of an unread fee alone is marked in the report", () => {
    const cells = file(
      "Amount; MCC; Fee",
      "-200,00; 5411; 3,50",
      "; 5812; ?",
      "-20,00; 5999; 1,00",
      "-30,00; 5999; 1,00",
    );
    const result = answer(cells, { feeIncluded: false });
    expect(reportOf(result, 2)!.marks).toContain("fee-unchecked");
    expect(result.money!.review).toBe(true);
  });

  it("ENG-03@engine, FR 8: a row of a loose fee alone is marked in the report", () => {
    const cells = file("Amount; Fee", "-200,00; ", "; 5,00", "-20,00; 1,00", "-30,00; ");
    const result = answer(cells);
    expect(reportOf(result, 2)!.marks).toContain("fee-unchecked");
  });
});

describe("fee: a line above the table that is not about the account", () => {
  const cells = file("Amount; Fee (USD)", "-200,00; 3,50", "-50,00;");

  it.each(["Overdraft charge: 5 USD", "Account fee: 5 USD", "Exchange rate 1 EUR = 1,10 USD", "USD"])(
    "ENG-03@engine, FR 8: «%s» names no account, and the fee is not taken off",
    (line) => {
      const result = answer(cells, {}, { lines: [line] });
      expect(signed(result)).toEqual(["-200.00", "-50.00"]);
      expect(unchecked(result)).toEqual([true, false]);
    },
  );

  it.each(["Currency: USD", "Opening balance 500,00 USD", "Рахунок у USD"])(
    "ENG-03@engine, FR 8: «%s» names it",
    (line) => {
      expect(signed(answer(cells, { feeIncluded: false }, { lines: [line] }))).toEqual(["-203.50", "-50.00"]);
    },
  );
});

describe("short forms in another letter case", () => {
  const column = (...values: string[]) =>
    lines("Date; Text; Amount; Qa", ...values.map((v, i) => `${13 + i}.01.2026; a${i}; -${12 + i},00; ${v}`));
  const eur = { lines: ["Account EUR"], chosenCurrency: "EUR" };

  it.each(["FR.", "fr.", "SFR", "sfr.", "KC", "ZL", "Zl."])(
    "ENG-05@engine FR 3: «%s» is not silently the EUR account's",
    (short) => {
      for (const cells of [column(short, "€", short), column(short, short, short)]) {
        const result = answer(cells, {}, eur);
        expect(result.open.map((field) => field.field)).toContain("currency");
        expect(result.money!.review).toBe(true);
      }
      expect(answer(column(short, short, short), {}, {}).money!.currency.value).toBeNull();
    },
  );

  it.each([
    ["FR", "DE", "FR"],
    ["fr", "mo", "di"],
    ["20 ft", "40 ft", "20 ft"],
    ["fr. Müller", "zl 5", "kc x"],
  ])("ENG-06@engine FR 9: «%s, %s, %s» is no currency column", (...values) => {
    const result = answer(column(...values), {}, eur);
    expect(result.open).toEqual([]);
    expect(result.money!.review).toBe(false);
  });

  it.each([
    "Währungskürzel",
    "Währungskennzeichen",
    "Währungseinheit",
    "Valutaslag",
    "Valutasort",
    "Munteenheid",
    "Whrg.",
  ])("ENG-06@engine FR 2: «%s» names a currency column", (name) => {
    const cells = lines(`Date; Text; Amount; ${name}`, "13.01.2026; a; -12,00; qq", "14.01.2026; b; -20,00;");
    expect(answer(cells, {}, eur).money!.review).toBe(true);
  });
});
