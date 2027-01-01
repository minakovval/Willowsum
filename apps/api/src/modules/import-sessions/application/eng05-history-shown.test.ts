import { describe, expect, it } from "vitest";
import type { HistoryParse, HistoryRow } from "../../file-parsers/index.ts";
import { shownHistory } from "./history-shown.ts";

const row = (n: number, over: Partial<HistoryRow>): HistoryRow =>
  ({
    row: n,
    date: "2026-01-01",
    amount: "-1.00",
    category: "Їжа",
    subcategory: null,
    transferMark: null,
    account: null,
    ...over,
  }) as HistoryRow;

const parse = (rows: HistoryRow[], marks: string[] = []): HistoryParse =>
  ({
    rows,
    transfers: { values: marks.map((value) => ({ value, count: 1, transfer: true })), more: false },
    operationTypes: null,
  }) as unknown as HistoryParse;

const accounts = (rows: HistoryRow[]) => shownHistory(parse(rows)).parsed.rows.map((r) => r.account);

describe("ENG-05@engine AC 15: the account values of a history file on the screen", () => {
  it("ENG-05@engine AC 15: a number shows its last 4, an ordinary name stays", () => {
    const rows = ["4111 1111 1111 1111", "26001234567", "Готівка", "Monobank 2", null].map((account, i) =>
      row(i, { account }),
    );
    expect(accounts(rows)).toEqual(["…1111", "…4567", "Готівка", "Monobank 2", null]);
  });

  it("ENG-05@engine AC 15: two accounts with the same last 4 digits stay two, in the order of the file", () => {
    const rows = ["5375410000001111", "4111111111111111", "5375410000001111"].map((account, i) =>
      row(i, { account }),
    );
    expect(accounts(rows)).toEqual(["…1111", "…1111 (2)", "…1111"]);
  });

  it("ENG-05@engine AC 15: a label never takes a value the file already writes so", () => {
    const rows = ["4111111111111111", "…1111"].map((account, i) => row(i, { account }));
    expect(accounts(rows)).toEqual(["…1111 (2)", "…1111"]);
  });

  it("ENG-05@engine AC 15: a raw value, as an earlier answer kept it, finds its label", () => {
    const shown = shownHistory(
      parse([row(1, { account: "5375410000001111" }), row(2, { account: "4111111111111111" })]),
    );
    expect(shown.account("4111111111111111")).toBe("…1111 (2)");
    expect(shown.account("…1111 (2)")).toBe("…1111 (2)");
    expect(shown.account("Готівка")).toBe("Готівка");
  });

  it("ENG-05@engine AC 15: a transfer mark is labelled alike in the rows and in the list of values", () => {
    const marks = ["Переказ на картку 5375410000001111", "Переказ на картку 4111111111111111"];
    const shown = shownHistory(
      parse(
        marks.map((transferMark, i) => row(i, { transferMark })),
        marks,
      ),
    );
    const listed = shown.parsed.transfers.values.map((v) => v.value);
    expect(listed).toEqual(["Переказ на картку …1111", "Переказ на картку …1111 (2)"]);
    expect(shown.parsed.rows.map((r) => r.transferMark)).toEqual(listed);
    expect(shown.mark(marks[1]!)).toBe(listed[1]);
  });

  it("ENG-05@engine AC 15: a category and a subcategory are masked", () => {
    const shown = shownHistory(
      parse([
        row(1, { category: "Картка 4111111111111111", subcategory: "IBAN UA213223130000026007233566001" }),
      ]),
    );
    expect(shown.parsed.rows[0]).toMatchObject({ category: "Картка …1111", subcategory: "IBAN …6001" });
  });
});
