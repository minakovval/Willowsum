import { describe, expect, it } from "vitest";
import { maskCells } from "./mask.ts";

/** Synthetic numbers, built so no real-looking literal sits in the source. */
const IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");

describe("ENG-07@engine FR 6: the source cells show numbers by their last 4 only", () => {
  it("ENG-07@engine FR 6: each cell is masked on its own", () => {
    expect(maskCells(["15.03.2026", `Переказ на ${IBAN}`, "-12.50"])).toEqual([
      "15.03.2026",
      "Переказ на …4821",
      "-12.50",
    ]);
  });

  it("ENG-07@engine FR 6: a number written over several cells keeps its last 4 digits only", () => {
    expect(maskCells(["x", "4111", "2222", "3333", "4444", "y"])).toEqual(["x", "…", "…", "…", "4444", "y"]);
    expect(maskCells(["UA00", "1111", "2222", "3333", "45"])).toEqual(["…", "…", "…", "…33", "45"]);
  });

  it("ENG-07@engine FR 6: two groups, amounts and dates stay as written", () => {
    const row = ["2026", "1000", "-1234.00", "15.03.2026", "2000", "3000"];
    expect(maskCells(row)).toEqual(row);
  });

  it("ENG-07@engine FR 6: a short account number shows its last 4 in a column of accounts, by role or by header, or without a header", () => {
    const col = (column: number, role: string, header: string | null) => ({
      column,
      role,
      header,
      named: true,
    });
    expect(maskCells(["1234567", "7654321"], [col(1, "reference", "Код"), col(2, "account", null)])).toEqual([
      "1234567",
      "…4321",
    ]);
    expect(
      maskCells(
        ["12345678", "26 009 876 543"],
        [col(1, "ignore", "Account Number"), col(2, "ignore", "Рахунок контрагента")],
      ),
    ).toEqual(["…5678", "…6543"]);
    expect(maskCells(["26001234567"], [col(1, "ignore", null)])).toEqual(["…4567"]);
    expect(maskCells(["Картка 2"], [col(1, "account", null)])).toEqual(["Картка 2"]);
  });

  it("ENG-07@engine AC7: the MCC, a whole amount and a balance side by side stay as written", () => {
    const columns = ["mcc", "amount", "balance"].map((role, i) => ({
      column: i + 1,
      role,
      header: role,
      named: true,
    }));
    expect(maskCells(["5411", "1200", "8800"], columns)).toEqual(["5411", "1200", "8800"]);
    const guessed = columns.map((c) => ({ ...c, named: false }));
    expect(maskCells(["4111", "2222", "3333"], guessed)).toEqual(["…", "…", "3333"]);
  });

  it("ENG-07@engine FR 6: split numbers — 8 and 8, 4-6-5, an empty cell between groups, full-width digits, in a description", () => {
    expect(maskCells(["41112222", "33334444"])).toEqual(["…", "…4444"]);
    expect(maskCells(["3782", "822463", "10005"])).toEqual(["…", "…", "…0005"]);
    expect(maskCells(["4111", "", "2222", "3333", "", "4444"])).toEqual(["…", "", "…", "…", "", "4444"]);
    expect(maskCells(["４１１１", "２２２２", "３３３３", "４４４４"])).toEqual(["…", "…", "…", "４４４４"]);
    expect(maskCells(["Рахунок 26001234567, оплата"])).toEqual(["Рахунок …4567, оплата"]);
    expect(maskCells(["20260315", "20260316"])).toEqual(["20260315", "20260316"]);
  });

  it("ENG-07@engine AC7: a date under a header that names a card stays as written", () => {
    const date = { column: 1, role: "value-date", header: "Дата списання з картки", named: false };
    expect(maskCells(["16.03.2026"], [date])).toEqual(["16.03.2026"]);
    expect(maskCells(["26001234567"], [date])).toEqual(["…4567"]);
  });

  it("ENG-07@engine FR 6: a number written after the date under such a header is hidden; a time is not", () => {
    const date = { column: 1, role: "value-date", header: "Дата списання з картки", named: false };
    for (const cell of ["16.03.2026, 26001234567", "2026-03-16 26001234", "16.03.2026 12:30, 26001234567"])
      expect(maskCells([cell], [date])[0]).not.toMatch(/\d{5}/);
    for (const cell of [
      "16.03.2026 12:30:45",
      "16.03.2026, 12:30",
      "2026-03-16T10:11:12.000Z",
      "2026-03-16T10:11:12+02:00",
    ])
      expect(maskCells([cell], [date])).toEqual([cell]);
  });

  it("ENG-07@engine AC7: a sum under a header that names an account stays as written, a number there does not", () => {
    const col = (header: string, role: string) => ({ column: 1, role, header, named: false });
    for (const header of ["Списано з рахунку", "Amount in account currency", "Сума в валюті рахунку"])
      for (const sum of ["12500.75", "-1500.75", "-12 500,75", "1,234,567.89", "1.234.567,89"])
        expect(maskCells([sum], [col(header, "exchange-rate")])).toEqual([sum]);
    for (const number of ["26001234567", "12-3456-7", "1234.567.89", "2600123456.78"])
      expect(maskCells([number], [col("Рахунок", "ignore")])[0]).toMatch(/^…\d{4}$/);
    expect(maskCells(["12345.67"], [col("Рахунок", "account")])).toEqual(["…4567"]);
  });

  it("ENG-07@engine FR 6: «р/р» and «a/c» name an account in a header and in a text", () => {
    const col = (header: string) => ({ column: 1, role: "ignore", header, named: false });
    for (const header of ["Р/р контрагента", "Р / р", "A/C No"])
      expect(maskCells(["26001234567"], [col(header)])).toEqual(["…4567"]);
    expect(maskCells(["Оплата на р/р 26001234567", "To a/c 12345678"])).toEqual([
      "Оплата на р/р …4567",
      "To a/c …5678",
    ]);
  });
});
