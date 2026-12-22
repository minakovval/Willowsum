import { describe, expect, it } from "vitest";
import { STATEMENT_ROWS } from "../../file-storage/synthetic-files.ts";
import { TABLE_LIMITS } from "../domain/table.ts";
import { excelRows, excelSheetNames, isExcelPackage } from "./xlsx.ts";
import { ods, odsRow } from "../../../../test/synthetic-ods.ts";

const cell = (attrs: string, text = "") => `<table:table-cell ${attrs}>${text}</table:table-cell>`;
const sheet = (name: string, rows: string) => `<table:table table:name="${name}">${rows}</table:table>`;

describe("ODS as a table (IMP-01@import FR 10)", () => {
  it("IMP-01@import FR 10: an ODS sheet gives its rows like a book's", () => {
    const bytes = ods();
    expect(isExcelPackage(bytes)).toBe(true);
    expect(excelSheetNames(bytes)).toEqual(["Виписка"]);
    expect(excelRows(bytes)).toEqual(STATEMENT_ROWS.map((r) => [...r]));
  });

  it("IMP-01@import FR 10: typed values, repeats, spaces and a second sheet", () => {
    const rows =
      `<table:table-row>` +
      cell('office:value-type="date" office:date-value="2026-10-01"', "<text:p>01.10.26</text:p>") +
      cell('office:value-type="float" office:value="-12.5"', "<text:p>-12,50 €</text:p>") +
      cell('office:value-type="boolean" office:boolean-value="true"') +
      cell("", '<text:p>a<text:s text:c="2"/>&amp;<text:span>b</text:span></text:p>') +
      `</table:table-row>` +
      `<table:table-row table:number-rows-repeated="2"><table:table-cell table:number-columns-repeated="3"/></table:table-row>` +
      `<table:table-row><table:table-cell table:number-columns-repeated="2"/>${cell("", "<text:p>x</text:p>")}</table:table-row>` +
      `<table:table-row table:number-rows-repeated="1048000"><table:table-cell table:number-columns-repeated="16000"/></table:table-row>`;
    const bytes = ods({ tables: sheet("One", rows) + sheet("Two", odsRow(["z"])) });
    expect(excelSheetNames(bytes)).toEqual(["One", "Two"]);
    expect(excelRows(bytes, "One")).toEqual([
      ["2026-10-01", "-12.5", "TRUE", "a  &b"],
      [],
      [],
      ["", "", "x"],
    ]);
    expect(excelRows(bytes, "Two")).toEqual([["z"]]);
  });

  it("IMP-01@import FR 8: repeats cannot make a table past the limits", () => {
    const wide = sheet(
      "S",
      `<table:table-row><table:table-cell office:value-type="float" office:value="1" table:number-columns-repeated="${TABLE_LIMITS.maxColumns + 1}"/></table:table-row>`,
    );
    expect(() => excelRows(ods({ tables: wide }))).toThrow(/columns/i);
    const long = sheet(
      "S",
      `<table:table-row table:number-rows-repeated="${TABLE_LIMITS.maxRows + 1}">${cell('office:value-type="float" office:value="1"')}</table:table-row>`,
    );
    expect(() => excelRows(ods({ tables: long }))).toThrow(/rows/i);
  });
});
