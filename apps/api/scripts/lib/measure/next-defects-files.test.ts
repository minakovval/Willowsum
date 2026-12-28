/**
 * ENG-12@engine FR 15: the fixed defects of today's engine as tests of the new one, on the invented files of the defect
 * list — encodings and sheets. SYNTHETIC rows.
 */
import { describe, it } from "vitest";

import { expectOperations } from "./defect.test-helper.ts";

describe("ENG-12@engine FR 15: encodings and sheets", () => {
  it("ENG-12@engine FR 15 #1723: a workbook with a sheet for each account is read from the first sheet only", async () => {
    await expectOperations(
      "defects/d1723-sheet-per-account.xlsx",
      ["2026-03-02 -10 ·", "2026-03-03 -4 ·", "2026-03-04 -7 ·"],
      { asks: ["accounts-split", "amount"] },
    );
  });

  it("ENG-12@engine FR 15 #1730: account sheets with different columns are read from the first sheet only", async () => {
    await expectOperations(
      "defects/d1730-sheets-different-columns.xlsx",
      ["2026-03-02 -4.5 ·", "2026-03-03 900 ·", "2026-03-05 -1.2 ·"],
      { asks: ["accounts-split", "amount"] },
    );
  });

  it("ENG-12@engine FR 15 #2205: UTF-8 without BOM in another script is read as a legacy encoding", async () => {
    await expectOperations("defects/d2205-utf8-no-bom.csv", ["2026-03-02 -15 SAR", "2026-03-03 -6.5 SAR"], {
      asks: ["amount"],
    });
  });

  it("ENG-12@engine FR 15 #2294: operations on a second sheet are not read behind a summary sheet", async () => {
    // The summary sheet also gets a question about the sum, with no variant to answer it.
    await expectOperations(
      "defects/d2294-summary-sheet-first.xlsx",
      ["2026-03-02 -10 ·", "2026-03-03 -10 ·"],
      { asks: ["amount"] },
    );
  });

  it("ENG-12@engine FR 15 #2460: a short UTF-8 file with only a currency sign in a column name is read as Windows-1251", async () => {
    await expectOperations(
      "defects/d2460-yen-only-utf8.csv",
      ["2026-10-05 -600 EUR", "2026-10-06 -720 EUR"],
      { asks: ["amount"] },
    );
  });
});
