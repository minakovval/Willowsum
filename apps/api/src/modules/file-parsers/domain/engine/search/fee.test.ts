// The bank's fee beside the amount (ENG-03 FR 8): proven by the balance chain or asked, never assumed. All data invented.
import { describe, expect, it } from "vitest";

import { input, lines, money, openFields, search, signed } from "./fixtures.test-helper.ts";
import type { SearchResult, TableAnswers } from "./search.ts";
import { readingsToShow } from "./variants.ts";

const answer = (cells: string[][], answers: Partial<TableAnswers>) =>
  search(cells, { answers: { table: input(cells).table.firstRecord, ...answers } });
const expense = { direction: [{ field: "table", value: "as-marked" }] } as const;
const fees = (result: SearchResult) =>
  result.reading!.operations.map((operation) => operation.fee?.toFixed(2) ?? null);
const unchecked = (result: SearchResult) =>
  result.reading!.operations.map((operation) => operation.marks.includes("fee-unchecked"));
const asked = (result: SearchResult) => result.open.flatMap((f) => (f.field === "fee" ? [f] : []));

/** «date; payee; amount; fee» from the 21st, and the balance where one is given. */
const file = (header: string, ...rows: string[]) =>
  lines(`Date; Payee; ${header}`, ...rows.map((row, i) => `${21 + i}.03.2026; Shop ${i}; ${row}`));

const noNet = file("Amount; Fee", "-200,00; 3,50", "-50,00; 0,00", "-20,00;");
/** Fees on the second and third row; a long chain, the balance from 1000,00 with the fees beside the amounts or within. */
const AMOUNTS = ["-15,00", "100,00", "-200,00", "-20,00", "-10,00", "-30,00", "-40,00", "-50,00", "-60,00"];
const chained = (separate: boolean) => {
  let cents = 100_000;
  const rows = AMOUNTS.map((amount, i) => {
    const fee = ["", "2,90", "3,50"][i] ?? "";
    cents += Number(amount.replace(",", "")) - (separate ? Number(fee.replace(",", "")) : 0);
    return `${amount}; ${fee}; ${money(cents)}`;
  });
  const [header, ...body] = file("Amount; Fee; Balance", ...rows);
  return [header!, ["", "Opening balance", "", "", "1000,00"], ...body];
};
const REST = AMOUNTS.slice(3).map((amount) => amount.replace(",", "."));

describe("fee", () => {
  it("ENG-03@engine, FR 8: the chain proves that the fee stands apart, and it is taken off once", () => {
    const result = search(chained(true));
    expect(result.feeIncluded).toBe(false);
    expect(asked(result)).toEqual([]);
    expect(signed(result)).toEqual(["-15.00", "97.10", "-203.50", ...REST]);
    expect(fees(result).slice(0, 4)).toEqual([null, "2.90", "3.50", null]);
    expect(result.status!.groups[0]!.status).toBe("verified");
  });

  it("ENG-03@engine, FR 8: the chain proves that the amounts hold the fee already", () => {
    const result = search(chained(false));
    expect(result.feeIncluded).toBe(true);
    expect(asked(result)).toEqual([]);
    expect(signed(result)).toEqual(["-15.00", "100.00", "-200.00", ...REST]);
    expect(fees(result).slice(0, 4)).toEqual([null, "2.90", "3.50", null]);
  });

  it("ENG-03@engine, AC 4: gross 100,00, fee 2,90, net 97,10 move the balance by 97,10, the fee once", () => {
    let cents = 100_000;
    const plain = [50, 10, 20, 30, 40, 60, 70].map((n) => `${n},00;; ${n},00`);
    const rows = [plain[0]!, "100,00; 2,90; 97,10", ...plain.slice(1)];
    const cells = file(
      "Gross; Fee; Net; Balance",
      ...rows.map((row) => `${row}; ${money((cents += Number(row.split(";")[2]!.replace(",", ""))))}`),
    );
    for (const [amount, feeIncluded] of [
      [4, true],
      [2, false],
    ] as const) {
      const result = answer(cells, { roles: { amount, balance: 5 } });
      expect(signed(result).slice(1, 4)).toEqual(["97.10", "10.00", "20.00"]);
      expect(fees(result).slice(0, 2)).toEqual([null, "2.90"]);
      expect(result.feeIncluded).toBe(feeIncluded);
      expect(unchecked(result)).not.toContain(true);
    }
  });

  it("ENG-03@engine, edge case 9: 200,00 and a fee of 3,50 without net and balance are asked about", () => {
    const card = search(noNet);
    expect(asked(card)).toMatchObject([{ record: 1, variants: ["included", "separate"], chosen: null }]);
    expect([asked(card)[0]!.amount.toFixed(2), asked(card)[0]!.fee.toFixed(2)]).toEqual(["200.00", "3.50"]);
    const result = answer(noNet, { roles: { amount: 2, balance: null }, ...expense });
    expect(openFields(result)).toContain("fee");
    expect(signed(result)).toEqual([null, "-50.00", "-20.00"]);
    expect(fees(result)).toEqual(["3.50", null, null]);
    expect(result.feeIncluded).toBeNull();
    expect(result.status!.groups[0]!.status).not.toBe("verified");
    for (const [feeIncluded, first] of [
      [true, "-200.00"],
      [false, "-203.50"],
    ] as const) {
      const answered = answer(noNet, { roles: { amount: 2, balance: null }, ...expense, feeIncluded });
      expect(openFields(answered)).not.toContain("fee");
      expect(signed(answered)).toEqual([first, "-50.00", "-20.00"]);
      expect(fees(answered)).toEqual(["3.50", null, null]);
    }
  });

  it("ENG-03@engine, edge case 10: the fee of the first row is taken once, the second is «комісію не звірено»", () => {
    const cells = file("Gross; Fee; Net", "100,00; -2,90; 97,10", "100,00; 2,90; 95,00");
    for (const [amount, feeIncluded] of [
      [4, true],
      [2, false],
    ] as const) {
      const result = answer(cells, { roles: { amount, balance: null }, ...expense, feeIncluded });
      expect(result.reading!.operations[0]!.amount!.toFixed(2)).toBe("97.10");
      expect(fees(result)).toEqual(["2.90", "2.90"]);
      expect(unchecked(result)).toEqual([false, true]);
      expect(result.money!.review).toBe(true);
    }
  });

  it("ENG-03@engine, FR 8: rows that fail are marked even where most of them fail", () => {
    const rows = ["100,00; 2,90; 95,00", "100,00; 2,90; 94,00", "100,00; 2,90; 97,10"];
    const roles = { amount: 4, balance: null };
    const result = answer(file("Gross; Fee; Net", ...rows), { roles, ...expense, feeIncluded: true });
    expect(unchecked(result)).toEqual([true, true, false]);
    expect(result.money!.review).toBe(true);
  });

  it("ENG-03@engine, FR 8: a fee not below the amount puts «separate» first", () => {
    const cells = file("Amount; Fee", "-2,00; 5,00", "-50,00; 0,00", "-20,00;");
    expect(asked(search(cells))[0]!.variants).toEqual(["separate", "included"]);
  });

  it("ENG-03@engine, FR 8: a pair of columns with a fee is asked about too", () => {
    const cells = file("Debit; Credit; Fee", "200,00;; 3,50", ";50,00;", "20,00;;");
    const roles = { amount: { out: 2, in: 3 }, balance: null };
    const result = answer(cells, { roles, ...expense });
    expect(asked(result)).toMatchObject([{ record: 1 }]);
    expect(signed(answer(cells, { roles, ...expense, feeIncluded: false }))).toEqual([
      "-203.50",
      "50.00",
      "-20.00",
    ]);
  });

  it("ENG-03@engine, FR 8: unsigned figures and a third column never tell which of them moved", () => {
    const cells = file("Amount; Fee; Total", "200,00; 3,50; 203,50", "50,00;; 50,00", "20,00;; 20,00");
    const roles = { amount: 2, balance: null };
    expect(openFields(answer(cells, { roles }))).toContain("fee");
    expect(signed(answer(cells, { roles, ...expense, feeIncluded: false }))[0]).not.toBe("200.00");
  });

  it("ENG-03@engine, FR 8: an answer about a fee nobody asked, or against the proof, is refused", () => {
    const proven = chained(true);
    expect(() => answer(proven, { feeIncluded: true })).toThrow();
    expect(signed(answer(proven, { feeIncluded: false }))[2]).toBe("-203.50");
    expect(() =>
      answer(file("Amount; Fee", "-200,00; 0,00", "-50,00;"), {
        roles: { amount: 2, balance: null },
        feeIncluded: false,
      }),
    ).toThrow();
  });

  it("ENG-03@engine, FR 8: two fee columns are not guessed at, their rows are to be looked at", () => {
    const cells = file("Amount; Fee; Commission", "-200,00; 3,50; 1,00", "-50,00;;", "-20,00;;");
    const result = answer(cells, { roles: { amount: 2, balance: null }, ...expense });
    expect(unchecked(result)).toEqual([true, false, false]);
    expect(result.money!.review).toBe(true);
  });

  it("ENG-03@engine, FR 8: a fee in money other than the currency column's is not added to the amount", () => {
    const cells = file(
      "Amount; Currency; Комісія (UAH)",
      "-200,00; USD; 3,50",
      "-50,00; USD;",
      "-20,00; USD;",
    );
    const result = answer(cells, { roles: { amount: 2, balance: null }, ...expense });
    expect(openFields(result)).not.toContain("fee");
    expect(signed(result)).toEqual(["-200.00", "-50.00", "-20.00"]);
    expect(unchecked(result)).toEqual([true, false, false]);
  });

  it("ENG-03@engine, FR 8: a fee column with money of its own in a row marks the rows beside to be looked at", () => {
    const cells = file("Amount; Fee", "-200,00; 3,50", "; 5,00", "-20,00;", "-30,00; 1,00");
    const result = answer(cells, { roles: { amount: 2, balance: null }, ...expense });
    expect(openFields(result)).not.toContain("fee");
    expect(result.money!.review).toBe(true);
    const marked = result.reading!.operations.filter((o) => o.marks.includes("fee-unchecked"));
    expect(marked.map((o) => o.record)).toEqual(expect.arrayContaining([1, 4]));
  });

  it("ENG-03@engine, FR 8: an unread fee leaves the movement beside it unknown", () => {
    const cells = file("Amount; Fee", "-200,00; 3,50", "-50,00; ?", "-20,00; 1,00", "-30,00; 1,00");
    const result = answer(cells, { roles: { amount: 2, balance: null }, ...expense, feeIncluded: false });
    expect(signed(result)).toEqual(["-203.50", null, "-21.00", "-31.00"]);
    expect(unchecked(result)).toEqual([false, true, false, false]);
    expect(result.open.flatMap((f) => (f.field === "row-amount" ? f.records : []))).toEqual([2]);
  });

  it("ENG-03@engine, FR 8: a fee printed as a row of its own stays an operation", () => {
    const cells = file("Amount; Fee", "-200,00; 3,50", "-3,50;", "-20,00;");
    const result = answer(cells, { roles: { amount: 2, balance: null }, ...expense, feeIncluded: true });
    expect(signed(result)).toEqual(["-200.00", "-3.50", "-20.00"]);
  });

  it("ENG-03@engine, FR 8: a column no header calls a fee is none", () => {
    const result = search(file("Amount; Extra", "-200,00; 3,50", "-50,00; 1,00", "-20,00;"));
    expect(openFields(result)).not.toContain("fee");
  });

  it("IMP-05@engine, AC 4: a card statement, every amount with a minus, asks the sign once, «витрата» first", () => {
    const cells = file("Card; Amount", "*1234; -12,50", "*1234; -30,00", "*1234; -7,10");
    const card = readingsToShow(input(cells));
    expect(card.kind).toBe("rows");
    if (card.kind !== "rows") return;
    expect(card.examples).toEqual([1]);
    expect(card.variants.map((variant) => variant.reads[0]!.amount!.toFixed(2))).toEqual(["-12.50", "12.50"]);
    const result = answer(cells, { roles: { amount: 3, balance: null } });
    expect(result.open).toMatchObject([{ field: "direction", variants: ["as-marked", "reversed"] }]);
    expect(result.direction!.rule!.value).toBeNull();
    expect(signed(result)).toEqual([null, null, null]);
  });
});
