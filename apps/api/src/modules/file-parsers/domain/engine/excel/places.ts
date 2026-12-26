// Where a record of `findSheetTables` stands in its book (ENG-13 FR 4, FR 6): the sheet, whether it is hidden, and which
// of its cells are formulas without a value. The sheets must be given in the order they were given to the tables.
import { CELL_KINDS } from "./values.ts";
import type { BookSheet } from "./workbook.ts";

export interface Place {
  readonly sheet: number;
  /** The record inside its sheet. */
  readonly record: number;
  /** Its row or its sheet is hidden: an operation from it carries a mark. */
  readonly hidden: boolean;
}

export interface Places {
  readonly at: (record: number) => Place;
  /** For `buildLedger`. */
  readonly unvalued: (record: number, column: number) => boolean;
}

export function placesOf(sheets: readonly BookSheet[]): Places {
  const sheetOf: number[] = [];
  const starts: number[] = [];
  const hidden = sheets.map((sheet) => new Set(sheet.hiddenRecords));
  sheets.forEach((sheet, index) => {
    starts.push(sheetOf.length);
    for (let i = 0; i < sheet.records.length; i++) sheetOf.push(index);
  });
  const at = (record: number): Place => {
    const sheet = sheetOf[record]!;
    const inside = record - starts[sheet]!;
    return {
      sheet,
      record: inside,
      hidden: sheets[sheet]!.visibility !== "visible" || hidden[sheet]!.has(inside),
    };
  };
  return {
    at,
    unvalued: (record, column) => {
      const place = at(record);
      return sheets[place.sheet]!.kinds[place.record]![column] === CELL_KINDS.formula;
    },
  };
}
