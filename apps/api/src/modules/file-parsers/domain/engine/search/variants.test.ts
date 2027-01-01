// What a card shows, the report of the rows and the refusals (ENG-06 FR 5, FR 10, FR 11; IMP-06 FR 1). Synthetic data.
import { describe, expect, it, vi } from "vitest";

import { codeTable } from "../text/tables.ts";
import { readText } from "../text/read-text.ts";
import { AMOUNTS, day, input, lines, search, statement } from "./fixtures.test-helper.ts";
import type * as Search from "./search.ts";
import { searchPrepared, SearchError, searchTable, type SearchInput, type TableAnswers } from "./search.ts";
import { MAX_FIELD_VARIANTS, MAX_TRIED_ANSWERS, readingsToShow, type Shown } from "./variants.ts";

vi.mock("./search.ts", async (original) => {
  const real = await original<typeof Search>();
  return { ...real, searchPrepared: vi.fn(real.searchPrepared) };
});

type Answers = Omit<TableAnswers, "table">;

const answered = (cells: readonly (readonly string[])[], answers: Answers): SearchInput => {
  const own = input(cells);
  return { ...own, answers: { table: own.table.firstRecord, ...answers } };
};

const show = (cells: readonly (readonly string[])[], answers?: Answers) =>
  readingsToShow(answers ? answered(cells, answers) : input(cells));

function rows(shown: Shown) {
  if (shown.kind !== "rows") throw new Error(shown.kind);
  return shown;
}

const amounts = (shown: Shown) =>
  rows(shown).variants.map((variant) => variant.reads[0]?.amount?.toFixed(2) ?? null);

const INVESTMENT = lines(
  "Дата; Назва; Кількість; Ціна; Позиція",
  "13.01.2026; Acme; 3; 10,00; 30",
  "14.01.2026; Borealis; 2; 11,50; 2",
);

const BROKER = lines(
  "Date; Description; Quantity; Sum",
  "13.01.2026; Dividend; ; 12,40 EUR",
  "14.01.2026; Dividend; ; 12,40 EUR",
  "15.01.2026; Buy Acme; 3; ",
  "16.01.2026; Buy Acme; 2; ",
  "17.01.2026; Sell Acme; 1; ",
);

describe("readings to show", () => {
  it("ENG-06@engine FR 11: a single candidate without proof is shown for confirmation, both directions on a row", () => {
    const shown = rows(
      show(lines("Date; Description; Amount", "13.01.2026; Shop A; 12,40", "14.01.2026; Shop B; 8,10")),
    );
    expect(shown.result.amount).toBeNull();
    expect(amounts(shown)).toEqual(["12.40", "-12.40"]);
    expect(shown.examples).toEqual([1]);
    for (const variant of shown.variants) {
      expect(variant.settles).toEqual(["amount", "direction"]);
      expect(variant).not.toHaveProperty("chosen");
      expect(variant).not.toHaveProperty("score");
    }
  });

  it("ENG-06@engine FR 5: sets that read the same operations are one variant with the doubt named", () => {
    // Two equal balance columns: either of them gives the same operations. Two more sums keep the column in question,
    // for a balance column itself is not offered as the amount (ENG-05 FR 2).
    const shown = show(
      lines(
        "Date; Amount; Saldo; Balance; Sum A; Sum B",
        "13.01.2026; -10,00; 90,00; 190,00; 1,00; 6,00",
        "14.01.2026; -20,00; 70,00; 170,00; 3,00; 9,00",
        "15.01.2026; -5,00; 65,00; 165,00; 2,00; 5,00",
        "16.01.2026; -7,00; 58,00; 158,00; 4,00; 8,00",
      ),
    );
    if (shown.kind !== "fields") throw new Error(shown.kind);
    const { variants } = shown.fields.find((field) => field.field === "amount")!;
    const own = variants.filter((variant) => variant.answers.roles!.amount === 1);
    expect(own).toHaveLength(1);
    expect(own[0]!.because).toBe("balance-chain");
    expect(own[0]!.doubts).toContain("balance");
  });

  it("ENG-06@engine edge case 12: an unknown balance header leaves the sum open, nothing is imported silently", () => {
    const shown = rows(
      show(lines("Дата; Опис; Likutis", "13.01.2026; Shop A; 512,40", "14.01.2026; Shop B; 498,10")),
    );
    expect(shown.result.reading).toBeNull();
    expect(shown.result.open.map((field) => field.field)).toContain("amount");
    expect(shown.variants.every((variant) => variant.because === "several-readings")).toBe(true);
    expect(amounts(shown)).toEqual(["512.40", "-512.40"]);
  });

  it("IMP-06@engine AC 1: a date column without proof gives both orders on one row with the basis, none chosen", () => {
    const shown = rows(
      show(lines("Date; Description; Amount", "03.04.2026; Shop A; -12,40", "05.06.2026; Shop B; -8,10")),
    );
    expect(shown.examples).toHaveLength(1);
    expect(new Set(shown.variants.map((variant) => variant.reads[0]!.date))).toEqual(
      new Set(["2026-04-03", "2026-03-04"]),
    );
    expect(shown.variants.every((variant) => variant.because.length > 0)).toBe(true);
    expect(shown.result.mainDates).toBeNull();
    expect(shown.result.open.map((field) => field.field)).toContain("date-order");
  });

  it("IMP-06@engine FR 1: a variant built on earlier answers keeps them", () => {
    const cells = lines(
      "Date; Posted; Amount",
      "13.01.2026; 15.01.2026; -1.234",
      "14.01.2026; 17.01.2026; -2.500",
    );
    const earlier = { primaryDate: 1, number: "comma" } as const;
    const shown = rows(show(cells, earlier));
    expect(shown.variants.length).toBeGreaterThan(0);
    for (const variant of shown.variants) {
      expect(variant.answers).toMatchObject(earlier);
      const result = searchTable({ ...input(cells), answers: variant.answers });
      expect(result.reading!.operations[0]!.date).toBe(variant.reads[0]!.date);
      expect(result.reading!.operations[0]!.amount!.toString()).toBe(variant.reads[0]!.amount!.toString());
    }
  });

  it("IMP-06@engine FR 1: more than four readings are asked field by field, nothing open vanishes", () => {
    const cells = lines("Date; A; B; C", "03.04.2026; 10,00; 3,00; 5,00", "05.06.2026; 20,00; 4,00; 6,00");
    const shown = show(cells);
    if (shown.kind !== "fields") throw new Error(shown.kind);
    expect(shown.fields.map((field) => field.field)).toEqual(shown.result.open.map((field) => field.field));
    const order = shown.fields.find((field) => field.field === "date-order")!;
    expect(order.variants.map((variant) => variant.answers.dateOrder)).toEqual(["dmy", "mdy"]);
    const amount = shown.fields.find((field) => field.field === "amount")!;
    expect(amount.variants.map((variant) => variant.answers.roles!.amount)).toEqual([1, 2, 3]);
    expect(amount.unshown).toBe(0);
  });

  it("ENG-06@engine FR 5: directions that read the same are one variant, confirmed and not asked twice", () => {
    const cells = lines("Date; Description; Amount", "13.01.2026; a; 0,00", "14.01.2026; b; 0,00");
    const shown = rows(show(cells, { roles: { amount: 2, balance: null } }));
    expect(shown.variants).toHaveLength(1);
    expect(shown.variants[0]!.doubts).toContain("direction");
  });

  it("ENG-06@engine FR 11: what has nothing to pick is listed, not lost", () => {
    const cells = lines("Date; Description; Amount", "13.01.2026; a; -12,40", "14.01.2026; b; 8,10");
    const shown = show(cells, {
      roles: { amount: 2, balance: null },
      direction: [{ field: "table", value: "as-marked" }],
    });
    expect(shown.kind).toBe("settled");
    const open = show(
      lines("Date; Amount; Balance", "13.01.2026; -10,00; 990,00", "14.01.2026; -20,00; 500,00"),
      {
        roles: { amount: 1, balance: 2 },
      },
    );
    for (const variant of open.kind === "rows" ? open.variants : []) {
      expect(variant.settles).toContain("direction");
    }
    if (open.kind === "settled") expect(open.result.open.length).toBeGreaterThan(0);
  });
});

describe("report of the rows", () => {
  it("ENG-06@engine edge case 8: two dividends are operations, three quantity rows stay in the report", () => {
    const shown = rows(show(BROKER));
    const result = searchTable({ ...input(BROKER), answers: shown.variants[0]!.answers });
    expect(result.reading!.operations.map((operation) => operation.amount!.toFixed(2))).toEqual([
      "12.40",
      "12.40",
    ]);
    expect(
      result.report.filter((row) => row.reason === "securities-quantity").map((row) => row.record),
    ).toEqual([3, 4, 5]);
    expect(result.report).toContainEqual({ record: 0, class: "header", reason: "header-line", marks: [] });
  });

  it("ENG-06@engine FR 10: while no columns are chosen every row is reported unread", () => {
    const result = search(BROKER);
    expect(result.reading).toBeNull();
    expect(result.report.map((row) => [row.record, row.reason])).toEqual([
      [0, "header-line"],
      ...[1, 2, 3, 4, 5].map((record) => [record, "not-read"]),
    ]);
  });

  it("ENG-06@engine FR 10: operations and report are all records of the table", () => {
    const cells = [...statement(AMOUNTS.slice(0, 6)), ["", "", "", ""], ["Total", "", "1,00", ""]];
    const result = searchTable(answered(cells, { roles: { amount: 2, balance: 3 } }));
    const listed = [
      ...result.reading!.operations.map((operation) => operation.record),
      ...result.report.map((row) => row.record),
    ].sort((a, b) => a - b);
    const { table } = input(cells);
    expect(listed).toEqual(Array.from({ length: table.lastRecord + 1 }, (_, record) => record));
  });
});

describe("refusal", () => {
  it("ENG-06@engine edge case 5: a statement of positions without money is refused as an investment one", () => {
    expect(show(INVESTMENT)).toEqual({ kind: "refused", reason: "investment-statement" });
  });

  it("ENG-06@engine FR 10: ISINs with a right check digit are a sign of securities, others are not", () => {
    const table = (a: string, b: string) =>
      lines("Date; Paper; Quantity; Price", `13.01.2026; ${a}; 3; 10,00`, `14.01.2026; ${b}; 2; 11,50`);
    expect(show(table("US0378331005", "US5949181045")).kind).toBe("refused");
    expect(show(table("US0378331006", "US5949181046")).kind).not.toBe("refused");
  });

  it("ENG-06@engine FR 10: a shop list, money under any header and a person's columns are not refused", () => {
    const shop = lines(
      "Date; Item; Quantity; Price",
      "13.01.2026; Bread; 2; 1,20",
      "14.01.2026; Milk; 1; 0,90",
    );
    expect(show(shop).kind).not.toBe("refused");
    expect(show(BROKER).kind).not.toBe("refused");
    const unnamed = lines("Date; Units; Other", "13.01.2026; 3; 10,00", "14.01.2026; 2; 11,50");
    expect(show(unnamed).kind).not.toBe("refused");
    const marked = lines(
      "Date; Units; Price; Quantity",
      "13.01.2026; 3; 10,00; 4 EUR",
      "14.01.2026; 2; 11,50; 5 EUR",
    );
    expect(show(marked).kind).not.toBe("refused");
    expect(show(INVESTMENT, { roles: { amount: 3, balance: null } }).kind).not.toBe("refused");
  });

  it("ENG-06@engine FR 10: a schedule of payments to come is refused, a past loan statement is not", () => {
    const schedule = (year: number) =>
      lines(
        "Date; Principal; Interest; Payment",
        `13.01.${year}; 100,00; 12,00; 112,00`,
        `13.02.${year}; 101,00; 11,00; 112,00`,
      );
    expect(show(schedule(2027))).toEqual({ kind: "refused", reason: "loan-schedule" });
    expect(show(schedule(2025)).kind).not.toBe("refused");
    const uk = lines("Дата; Тіло; Відсотки", "13.01.2027; 100,00; 12,00", "13.02.2027; 101,00; 11,00");
    expect(show(uk)).toEqual({ kind: "refused", reason: "loan-schedule" });
    // One order of the dates is in the past: in doubt no refusal.
    const either = lines(
      "Date; Principal; Interest",
      "05.07.2026; 100,00; 12,00",
      "06.07.2026; 101,00; 11,00",
    );
    expect(readingsToShow(input(either, { uploadedOn: "2026-06-15" })).kind).not.toBe("refused");
  });
});

describe("refusal of a statement that holds operations", () => {
  it("ENG-06@engine FR 10: a loan statement with payments made is not refused for one date to come", () => {
    const due = lines(
      "Date; Next due; Description; Amount; Principal; Interest",
      "13.11.2026; 13.12.2026; Payment; -112,00; 101,00; 11,00",
      "13.12.2026; 13.01.2027; Payment; -112,00; 102,00; 10,00",
    );
    expect(show(due).kind).not.toBe("refused");
    const upcoming = lines(
      "Date; Description; Amount; Principal; Interest",
      "13.11.2026; Payment; -112,00; 101,00; 11,00",
      "13.12.2026; Payment; -112,00; 102,00; 10,00",
      "13.01.2027; Upcoming; -112,00; 103,00; 9,00",
    );
    expect(show(upcoming).kind).not.toBe("refused");
    const underWay = lines(
      "Date; Principal; Interest; Payment",
      "13.12.2026; 101,00; 11,00; 112,00",
      "13.01.2027; 102,00; 10,00; 112,00",
    );
    expect(show(underWay)).toEqual({ kind: "refused", reason: "loan-schedule" });
  });

  it("ENG-06@engine FR 10: money of a broker statement under a price or among the texts is not refused", () => {
    const price = lines(
      "Date; Description; Shares; Price; Currency",
      "13.01.2026; Dividend; ; 12,40; EUR",
      "14.01.2026; Buy Acme; 2; 10,00; EUR",
      "15.01.2026; Buy Acme; 3; 10,00; EUR",
    );
    expect(show(price).kind).not.toBe("refused");
    const text = lines(
      "Date; Description; Shares; Price; Details",
      "13.01.2026; Dividend; ; ; 12,40",
      "14.01.2026; Buy; 3; 10,00; Acme",
      "15.01.2026; Buy; 2; 10,00; Acme",
    );
    expect(show(text).kind).not.toBe("refused");
  });
});

describe("answers of a person", () => {
  it("ENG-06@engine edge case 10: a variant picked while no chain holds still tells where the file breaks", () => {
    const rows20 = statement(AMOUNTS);
    rows20.splice(9, 1);
    const cells = [["Date", "Description", "Amount", "Balance"], ...rows20];
    const shown = rows(show(cells));
    expect(shown.result.breaks).toEqual({ from: 9, to: 10 });
    const own = shown.variants.filter((variant) => variant.answers.roles!.amount === 2);
    expect(own).toHaveLength(2);
    for (const variant of own) {
      expect(variant.doubts).toContain("balance");
      const result = searchTable({ ...input(cells), answers: variant.answers });
      expect(result.breaks).toEqual({ from: 9, to: 10 });
    }
  });

  it("ENG-06@engine FR 11: sides the proven direction reverses are proven, not said by the person", () => {
    // Column X is money coming and Y money going: the person names them the other way round.
    const cells = [
      ["Date", "X", "Y", "Balance"],
      ...statement(AMOUNTS).map(([date, , amount, balance]) =>
        amount!.startsWith("-") ? [date!, "", amount!.slice(1), balance!] : [date!, amount!, "", balance!],
      ),
    ];
    const result = searchTable(answered(cells, { roles: { amount: { out: 1, in: 2 }, balance: 3 } }));
    expect(result.columns.slice(1, 3)).toMatchObject([
      { value: "credit", basis: "proof" },
      { value: "debit", basis: "proof" },
    ]);
  });

  it("ENG-06@engine FR 11: a person's columns that read no operation leave the amount open", () => {
    const cells = lines(
      "Date; Note; Amount; Other",
      "13.01.2026; a; 12,40; ",
      "14.01.2026; b; 8,10; ",
      "Total; ; 20,50; 7,00",
    );
    const result = searchTable(answered(cells, { roles: { amount: 3, balance: null } }));
    expect(result.amount).toBeNull();
    expect(result.reading).toBeNull();
    expect(result.open.map((field) => field.field)).toContain("amount");
    expect(result.report).toHaveLength(4);
  });

  it("ENG-06@engine FR 11: an answer that cannot apply is refused without its value, a proven one is taken", () => {
    const proven = lines(
      "Date; Posted; Amount",
      "13.01.2026; 14.01.2026; -12,40",
      "15.01.2026; 16.01.2026; -8,10",
    );
    const wrong: Answers[] = [{ dateOrder: "mdy" }, { year: 2024 }, { primaryDate: 2 }, { number: "dot" }];
    for (const answers of wrong) {
      expect(() => searchTable(answered(proven, answers))).toThrow(new SearchError("ANSWER_INVALID"));
    }
    for (const answers of [{ dateOrder: "dmy" }, { year: 2026 }, { number: "comma" }] as Answers[]) {
      expect(() => searchTable(answered(proven, answers))).not.toThrow();
    }
  });

  it("ENG-06@engine FR 11: the order applies to the column that is open among several", () => {
    const cells = lines(
      "Date; Posted; Amount",
      "03.04.2026; 14.01.2026; -12,40",
      "05.06.2026; 16.01.2026; -8,10",
    );
    const result = searchTable(answered(cells, { dateOrder: "mdy" }));
    expect(result.dates!.columns.map((column) => column.rule.value)).toEqual(["mdy", "dmy"]);
  });

  it("ENG-06@engine FR 5: a chain that breaks at a header line read as an operation is told", () => {
    const cells = lines(
      "Date; Amount; Balance",
      "12.01.2026; -5,00; 500,00",
      "13.01.2026; -10,00; 990,00",
      "14.01.2026; -10,00; 980,00",
      "15.01.2026; -10,00; 970,00",
    );
    const own = input(cells);
    const table = { ...own.table, headerRecords: [0, 1], firstRecord: 2 };
    const result = searchTable({
      ...own,
      table,
      answers: { table: 2, roles: { amount: 1, balance: 2 } },
    });
    expect(result.reading!.operations.map((operation) => operation.record)).toContain(1);
    expect(result.breaks).toEqual({ from: 1, to: 2 });
  });
});

describe("growth is a count of searches", () => {
  const searches = (cells: string[][]) => {
    vi.mocked(searchPrepared).mockClear();
    readingsToShow(input(cells));
    return vi.mocked(searchPrepared).mock.calls.length;
  };
  // One search for the table, the tree, and the fields.
  const bound = 1 + MAX_TRIED_ANSWERS + 6 * MAX_FIELD_VARIANTS;

  it("ENG-06@engine FR 3: 5,000 rows of 12 figure columns stay within the bound", { timeout: 60_000 }, () => {
    const header = ["Date", ...Array.from({ length: 12 }, (_, c) => `C${c}`)];
    const cells = [
      header,
      ...Array.from({ length: 5000 }, (_, row) => [
        "03.04.2026",
        ...Array.from({ length: 12 }, (_, c) => `${1 + ((row * 7 + c * 13) % 991)},00`),
      ]),
    ];
    expect(searches(cells)).toBeLessThanOrEqual(bound);
  });

  it("ENG-06@engine FR 3: answers that read alike stop at MAX_TRIED_ANSWERS searches", () => {
    // Twenty copies of one column: every answer reads the same, so only the count of tries can stop the tree.
    const copies = 20;
    const cells = [
      ["Date", ...Array.from({ length: copies }, (_, c) => `C${c}`)],
      ...[12, 8, 31].map((size, row) => [day(row), ...Array<string>(copies).fill(`${size},00`)]),
      // A row without a date is no operation: here alone the columns differ, so they are not one column.
      ["", ...Array.from({ length: copies }, (_, c) => `${c + 100},00`)],
    ];
    const used = searches(cells);
    expect(readingsToShow(input(cells)).kind).toBe("fields");
    // The table, the bounded tree, then the amounts and the directions field by field.
    expect(used).toBeLessThanOrEqual(1 + MAX_TRIED_ANSWERS + MAX_FIELD_VARIANTS);
  });

  it("ENG-06@engine FR 3: 512 columns stay within the bound", { timeout: 60_000 }, () => {
    const cells = [3, 4].map((day) => [
      `0${day}.05.2026`,
      ...Array.from({ length: 511 }, (_, c) => `${c + day},00`),
    ]);
    expect(searches(cells)).toBeLessThanOrEqual(bound);
  });
});

describe("one row of an answered table", () => {
  it("ENG-06@engine edge case 6: the only row that goes the other way is turned on its own", () => {
    // Four links, too few to prove: the person answers the table, and the oldest row has no link at all.
    const cells = statement([5000, -1200, -300, -450, -99]).map(([date, text, amount, balance]) => [
      date!,
      text!,
      amount!.replace("-", ""),
      balance!,
    ]);
    const table = lines("Date; Description; Amount; Balance");
    const roles = { amount: 2, balance: 3 };
    const out = (value: "as-marked" | "reversed", turn: boolean) =>
      searchTable(
        answered([...table, ...cells], {
          roles,
          direction: [
            { field: "table", value },
            ...(turn ? [{ field: "row" as const, row: 1, value: "in" as const }] : []),
          ],
        }),
      ).reading!.operations.map((operation) => operation.amount?.toFixed(2));
    const value = out("as-marked", false)[1]!.startsWith("-") ? "as-marked" : "reversed";
    expect(out(value, false)).toEqual(["-50.00", "-12.00", "-3.00", "-4.50", "-0.99"]);
    expect(out(value, true)).toEqual(["50.00", "-12.00", "-3.00", "-4.50", "-0.99"]);
  });
});

describe("text of the same file in another code page", () => {
  it("IMP-06@engine AC 3: a difference only in descriptions is offered by name, not asked", () => {
    const reverse = new Map(Array.from(codeTable("windows-1251"), (code, byte) => [code, byte] as const));
    const text = "Дата;Опис;Сума\n13.01.2026;Сільпо Київ;-12,40\n14.01.2026;Аптека Доброго Дня;-8,10\n";
    const bytes = Uint8Array.from(Array.from(text), (char) => reverse.get(char.codePointAt(0)!)!);
    const file = readText(bytes, { declared: null });
    if (file.kind !== "text") throw new Error(file.reason);
    expect(file).toMatchObject({ encoding: "windows-1251", text, namesReadAs: "windows-1251" });
    expect(file.alternatives.length).toBeGreaterThan(0);
  });
});
