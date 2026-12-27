// The state of a row is never passed over (ENG-07 FR 10, issue #2598): a column of states under an unknown header, a
// state printed on a row of its own, odd punctuation, and a break in a currency that has no open state.
import { describe, expect, it } from "vitest";

import { AMOUNTS, day, input, money } from "./fixtures.test-helper.ts";
import { searchTable, type SearchResult, type TableAnswers } from "./search.ts";

const run = (cells: string[][], answers: Partial<TableAnswers> = {}) => {
  const base = input(cells);
  return searchTable({ ...base, answers: { table: base.table.firstRecord, ...answers } });
};
const SIGNED: Partial<TableAnswers> = {
  roles: { amount: 2, balance: null },
  direction: [{ field: "table", value: "as-marked" }],
};
const HEAD = ["Date", "Payee", "Amount", "Status"];
const op = (i: number, state = "") => [day(i), `Shop ${i}`, money(-1000 - i), state];
const note = (state: string, date = "", text = "") => [date, text, "", state];

const asked = (result: SearchResult) =>
  result.open.flatMap((field) => (field.field === "state" ? [field.value] : []));
const askedAt = (result: SearchResult) =>
  result.open.flatMap((field) => (field.field === "state" ? [[field.value, field.record]] : []));
const marked = (result: SearchResult) =>
  result.reading!.operations.flatMap(({ record, marks }) =>
    marks.includes("state-unplaced") ? [record] : [],
  );
const records = (result: SearchResult) => result.reading!.operations.map(({ record }) => record);

const column = (values: readonly string[], head = "Qa") => [
  ["Date", "Payee", "Amount", head],
  ...values.map((value, i) => [day(i), `Shop ${i}`, money(-1000 - i), value]),
];
const many = (value: string, n: number) => Array.from({ length: n }, () => value);

describe("a state column under an unknown header", () => {
  it("ENG-07@engine, FR 10: a list of repeated values with one declined is the state without a majority", () => {
    const result = run(column([...many("Expired", 8), ...many("Declined", 2)]), SIGNED);
    expect(asked(result)).toEqual(["Expired", "Declined"]);
  });

  it("ENG-07@engine, FR 10: a text column where one text is such a word is no state column", () => {
    const texts = [..."ABCDEFGHI"].map((letter) => `Shop ${letter}`);
    expect(asked(run(column([...texts, "Declined"]), SIGNED))).toEqual([]);
    // Few values, but hardly any of them repeats; digits; no word of a state that did not pass.
    expect(asked(run(column(["Food", "Rent", "Travel", "Gifts", "Declined"]), SIGNED))).toEqual([]);
    expect(asked(run(column([...many("Lot 7", 8), "Declined"]), SIGNED))).toEqual([]);
    expect(asked(run(column([...many("Food", 8), ...many("Rent", 2)]), SIGNED))).toEqual([]);
    expect(asked(run(column([...many("Food", 8), "Declined"], "Description"), SIGNED))).toEqual([]);
  });
});

describe("a note under the table", () => {
  it("ENG-07@engine, FR 10: a word on a line of its own makes no state column of payees", () => {
    const names = [..."AAAABBBBCCCC"].map((letter) => `Shop ${letter}`);
    for (const word of ["Cancelled", "Pending"]) {
      for (const gap of [[], [["", "", "", ""]]]) {
        const result = run([...column(names, "Kto"), ...gap, ["", "", "", word]], SIGNED);
        expect(asked(result)).toEqual([]);
        expect(result.reading!.operations.some((operation) => operation.pending)).toBe(false);
      }
    }
  });

  it("ENG-07@engine, FR 10: nor does it with a printed balance or total between", () => {
    const names = [..."AAAABBBBCCCC"].map((letter) => `Shop ${letter}`);
    for (const line of ["Total", "Closing balance"]) {
      const cells = [...column(names, "Kto"), ["", line, "-123,45", ""], ["", "", "", "Cancelled"]];
      expect(asked(run(cells, SIGNED))).toEqual([]);
    }
  });
});

describe("a state on a row of its own", () => {
  it("ENG-07@engine, FR 10: a row before the first operation stands above its operation", () => {
    for (const row of [note("Declined"), note("Declined", day(0)), note("Declined", "", "note")]) {
      const cells = [HEAD, row, op(1), op(2, "Booked"), op(3, "Booked")];
      const result = run(cells, SIGNED);
      expect(askedAt(result)).toEqual([["Declined", 2]]);
      expect(marked(result)).toEqual([]);
      const told = run(cells, { ...SIGNED, states: [{ value: "Declined", meaning: "void" }] });
      expect(records(told)).toEqual([3, 4]);
    }
  });

  it("ENG-07@engine, FR 10: the neighbour without a state of its own is the one the row speaks of", () => {
    const below = [HEAD, op(0, "Booked"), note("Declined", day(0)), op(1), op(2, "Booked")];
    expect(askedAt(run(below, SIGNED))).toEqual([["Declined", 3]]);
    expect(marked(run(below, SIGNED))).toEqual([]);
    const above = [HEAD, op(0), note("Declined", day(0)), op(1, "Booked"), op(2, "Booked")];
    expect(askedAt(run(above, SIGNED))).toEqual([["Declined", 1]]);
    expect(marked(run(above, SIGNED))).toEqual([]);
  });

  it("ENG-07@engine, FR 10: a row after the last operation stands below it, a blank line between or not", () => {
    for (const gap of [[], [["", "", "", ""]]]) {
      const result = run([HEAD, op(0), op(1), op(2), ...gap, note("Declined")], SIGNED);
      expect(askedAt(result)).toEqual([["Declined", 3]]);
      expect(marked(result)).toEqual([]);
    }
  });

  it("ENG-07@engine, FR 10: a declined payment with its date and payee but no amount keeps its own state", () => {
    const attempt = [day(2), "Netflix", "", "Declined"];
    // A neighbour that prints no state is marked: the row may still speak of it.
    const files: [string[][], number[]][] = [
      [[HEAD, op(0), op(1), op(2), attempt], [3]],
      [[HEAD, op(0, "Booked"), op(1, "Booked"), attempt, op(3, "Booked")], []],
      [[HEAD, op(0), op(1, "Pending"), attempt, op(3), op(4)], [4]],
    ];
    for (const [cells, doubted] of files) {
      const result = run(cells, SIGNED);
      const own = cells.indexOf(attempt);
      expect(askedAt(result)).toContainEqual(["Declined", own]);
      expect(marked(result)).toEqual(doubted);
      const told = run(cells, { ...SIGNED, states: [{ value: "Declined", meaning: "void" }] });
      expect(records(told)).toEqual(records(result));
    }
  });

  it("ENG-07@engine, FR 10: without proof both neighbours are marked for review", () => {
    for (const date of ["", day(1)]) {
      const cells = [HEAD, op(0), op(1), note("Declined", date), op(2), op(3)];
      const result = run(cells, SIGNED);
      expect(askedAt(result)).toEqual([["Declined", 2]]);
      expect(marked(result)).toEqual([2, 4]);
      expect(result.money!.review).toBe(true);
      const told = run(cells, { ...SIGNED, states: [{ value: "Declined", meaning: "void" }] });
      expect(records(told)).toEqual([1, 4, 5]);
      expect(marked(told)).toEqual([4]);
      expect(told.report).toContainEqual(
        expect.objectContaining({ record: 2, reason: "state-not-passing", marks: ["state-unplaced"] }),
      );
      expect(told.money!.review).toBe(true);
    }
  });

  it("ENG-07@engine, FR 10: proofs that contradict each other leave the rows marked", () => {
    const cells = [HEAD, note("Declined"), op(0), op(1), op(2), note("Cancelled")];
    const result = run(cells, SIGNED);
    expect(askedAt(result)).toEqual([
      ["Declined", 2],
      ["Cancelled", 4],
    ]);
    expect(marked(result)).toEqual([2, 4]);
  });

  it("ENG-07@engine, FR 10: a passed state on a row of its own marks nothing", () => {
    const result = run([HEAD, op(0, "Booked"), note("Booked", day(0)), op(1, "Booked")], SIGNED);
    expect(asked(result)).toEqual([]);
    expect(marked(result)).toEqual([]);
  });
});

describe("a row that is not the state of its neighbour", () => {
  const shop = (i: number, name: string, state = "") => [day(i), name, money(-1000 - i), state];
  const void_ = (cells: string[][], value: string) =>
    run(cells, { ...SIGNED, states: [{ value, meaning: "void" }] });

  it("ENG-07@engine, FR 10: a shop named «Total» keeps the state printed beside it", () => {
    const below = [HEAD, op(0), op(1), shop(2, "TOTAL"), note("Declined"), op(3), op(4), note("Declined")];
    expect(askedAt(run(below, SIGNED))).toEqual([["Declined", 3]]);
    expect(records(void_(below, "Declined"))).toEqual([1, 2, 5]);
    const above = [HEAD, note("Declined"), op(0), op(1), note("Declined"), shop(2, "Total"), op(3), op(4)];
    expect(records(void_(above, "Declined"))).toEqual([3, 6, 7]);
  });

  it("ENG-07@engine, FR 10: a dated row without an amount keeps its state beside rows with their own", () => {
    const own = [day(4), "Shop X", "", "Declined"];
    const booked = [0, 1, 2].map((i) => op(i, "Booked"));
    for (const at of [0, 1, 3]) {
      const cells = [HEAD, ...booked.slice(0, at), own, ...booked.slice(at)];
      const result = run(cells, SIGNED);
      expect(askedAt(result)).toEqual([["Declined", at + 1]]);
      expect(records(void_(cells, "Declined"))).toEqual([1, 2, 3, 4].filter((i) => i !== at + 1));
      expect(marked(result)).toEqual([]);
    }
  });

  it("ENG-07@engine, FR 10: a dated and described row without an amount marks a neighbour without a state", () => {
    const own = [day(4), "Shop X", "", "Declined"];
    expect(marked(run([HEAD, op(0), op(1), op(2), own], SIGNED))).toEqual([3]);
    expect(marked(run([HEAD, own, op(0), op(1), op(2)], SIGNED))).toEqual([2]);
  });

  it("ENG-07@engine, FR 10: neither such a row nor a line beside a stated row proves a side for the others", () => {
    const rows = [op(0), op(1), note("Declined"), op(2), op(3)];
    expect(marked(run([HEAD, ...rows, [day(5), "Shop X", "", "Declined"]], SIGNED))).toEqual([2, 4, 5]);
    expect(marked(run([HEAD, ...rows, op(4, "Booked"), note("Pending")], SIGNED))).toEqual([2, 4, 6]);
  });

  it("ENG-07@engine, FR 10: a line under a last row that has its own state marks that row", () => {
    const cells = [HEAD, op(0, "Booked"), op(1, "Booked"), op(2, "Booked"), note("Pending")];
    expect(marked(run(cells, SIGNED))).toEqual([3]);
  });

  it("ENG-07@engine, FR 10: a dated line among rows with their own states keeps its state", () => {
    const cells = [HEAD, op(0, "Booked"), op(1, "Booked"), note("Declined", day(1)), op(2, "Booked")];
    expect(askedAt(run(cells, SIGNED))).toEqual([["Declined", 3]]);
    expect(records(void_(cells, "Declined"))).toEqual([1, 2, 4]);
  });

  it("ENG-07@engine, FR 10: a side proven elsewhere does not settle a line among rows with their own states", () => {
    const cells = [
      HEAD,
      op(0),
      note("Declined"),
      op(1, "Booked"),
      op(2, "Booked"),
      note("Pending"),
      op(3, "Booked"),
    ];
    expect(marked(run(cells, SIGNED))).toEqual([4, 6]);
  });
});

describe("a word outside the state column", () => {
  it("ENG-07@engine, FR 10: a line of text under the table is no state", () => {
    const rows = [op(0, "Booked"), op(1, "Booked"), op(2, "Booked")];
    const result = run([HEAD, ...rows, ["", "Cancelled", "", ""]], SIGNED);
    expect(records(result)).toEqual([1, 2, 3]);
    expect(asked(result)).toEqual([]);
  });
});

/** The table finder may take a row of a state for a line of the header. */
describe("a row of a state taken for a header", () => {
  const opened = (...rows: string[][]) => [HEAD, ["", "Opening balance", "", ""], ...rows];

  it("ENG-07@engine, FR 10: a word that only looks like booked is asked above the first operation", () => {
    const result = run([HEAD, note("Booked?", "", "Note"), op(0), op(1, "Booked"), op(2, "Booked")], SIGNED);
    expect(askedAt(result)).toEqual([["Booked?", 2]]);
  });

  it("ENG-07@engine, FR 10: a word the rows print too is their state, and the column stays one", () => {
    const rows = [op(0), op(1, "Zorg"), op(2, "Booked"), op(3, "Booked")];
    const result = run([HEAD, note("Zorg", "", "Note"), ...rows], SIGNED);
    expect(result.open).toContainEqual(expect.objectContaining({ value: "Zorg", count: 2 }));
  });

  it("ENG-07@engine, FR 10: rows of a state between the first operations stay between them", () => {
    const above = (i: number) => [note("Pending", "", "Note"), op(i)];
    const rows = [...above(0), ...above(1), ...above(2), op(3, "Pending"), op(4, "Pending")];
    const result = run(opened(...rows), SIGNED);
    expect(asked(result)).toEqual(["Pending"]);
  });
});

describe("a word with other punctuation", () => {
  it("ENG-07@engine, FR 10: only the word as written is passed without a question", () => {
    for (const value of ["Completed?", "-Booked", "(Booked)", "Booked*", "Booked..", "Booked (EUR)"]) {
      const result = run(column(["Booked", value, "Booked"], "Status"), SIGNED);
      expect(asked(result)).toEqual([value]);
      const told = run(column(["Booked", value, "Booked"], "Status"), {
        ...SIGNED,
        states: [{ value, meaning: "passed" }],
      });
      expect(asked(told)).toEqual([]);
    }
    for (const value of ["booked.", "  BOOKED  ", "Completed"]) {
      expect(asked(run(column(["Booked", value], "Status"), SIGNED))).toEqual([]);
    }
  });
});

describe("a difference in a currency without an open state", () => {
  /** Rows of two currencies with a running balance each; the printed closing balance of CHF is off by 7,00. */
  function file(open: "EUR" | "CHF" | null, off = 700) {
    const balance = { EUR: 100_000, CHF: 500_000 };
    const rows = AMOUNTS.slice(0, 16).map((cents, i) => {
      const code = i % 2 === 0 ? "EUR" : "CHF";
      balance[code] += cents;
      return [day(i), `Shop ${i}`, money(cents), code, "Booked", money(balance[code])];
    });
    if (open) rows.push([day(16), "Shop", "-30,00", open, "Zorg", ""]);
    return [
      ["Date", "Payee", "Amount", "Currency", "Status", "Balance"],
      ...rows,
      ["", "Closing balance", "", "CHF", "", money(balance.CHF + off)],
    ];
  }
  /** The person named the columns: without it the search does not take a balance off its chain. */
  const read = (cells: string[][]) => run(cells, { roles: { amount: 2, balance: 5 } });
  const group = (result: SearchResult, currency: string) =>
    result.status!.groups.find((own) => own.currency === currency)!;

  it("ENG-07@engine, FR 8: the difference of the other currency stays told", () => {
    const bare = group(read(file(null)), "CHF");
    expect(bare).toMatchObject({ status: "mismatch", difference: { kind: "closing-balance" } });
    const result = read(file("EUR"));
    expect(asked(result)).toEqual(["Zorg"]);
    const { status, difference, review, question } = bare;
    expect(group(result, "CHF")).toMatchObject({ status, difference, review, question });
    expect(group(result, "EUR")).toMatchObject({ status: "unverified", reason: "state-open" });
    expect(result.status!.status).toBe("mismatch");
  });

  it("ENG-07@engine, FR 8: in doubt whose the open state is, the difference is not named", () => {
    /** Printed ends of CHF, 7,00 off. `balances`: the rows print the running balance of their currency. */
    const mismatched = (own: string[], balances: boolean, role: number | null) => {
      const balance = { EUR: 100_000, CHF: 500_000 };
      const rows = AMOUNTS.slice(0, 12).map((cents, i) => {
        const code = i % 2 === 0 ? "EUR" : "CHF";
        balance[code] += cents;
        return [day(i), `Shop ${i}`, money(cents), code, "Booked", balances ? money(balance[code]) : ""];
      });
      rows.splice(5, 0, own);
      const cells = [
        ["Date", "Payee", "Amount", "Currency", "Status", "Balance"],
        ["", "Opening balance", "", "CHF", "", money(500_000)],
        ...rows,
        ["", "Closing balance", "", "CHF", "", money(balance.CHF + 700)],
      ];
      const result = run(cells, {
        roles: { amount: 2, balance: role },
        direction: [{ field: "table", value: "as-marked" }],
        currency: { kind: "by-row", rest: null },
      });
      expect(asked(result)).toHaveLength(1);
      return result.status!.groups.flatMap((own) => (own.status === "mismatch" ? [own.currency] : []));
    };
    const pending = (code: string) => [day(4), "Shop", "-30,00", code, "Zorg", ""];
    expect(mismatched(pending("EUR"), true, 5)).toEqual(["CHF"]);
    expect(mismatched(pending("EUR"), false, null)).toEqual(["CHF"]);
    // One balance column that no currency splits; a row between two currencies; a row without a currency.
    expect(mismatched(pending("EUR"), false, 5)).toEqual([]);
    expect(mismatched(["", "", "", "", "Zorg", ""], true, 5)).toEqual([]);
    expect(mismatched(pending(""), false, null)).toEqual([]);
  });

  it("ENG-07@engine, FR 8: with an open state in the same currency the difference is not named", () => {
    const result = read(file("CHF"));
    expect(group(result, "CHF")).toMatchObject({ reason: "state-open", difference: null });
  });
});
