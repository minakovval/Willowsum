import { describe, expect, it } from "vitest";
import { errorFileCsv, type ErrorRow } from "./error-file.ts";
import { readCorrectedErrorFile } from "./error-file-profile.ts";

/** IMP-14@import FR 4: the built-in profile «Файл помилок» in memory; synthetic rows. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const rows: ErrorRow[] = [
  {
    row: 3,
    reason: "unreadable",
    date: "2026-04-15",
    amount: "-10.55",
    currency: "EUR",
    description: "=Кава, дві",
    balance: "100.00",
    account: "Картка",
    category: "Продукти",
    note: null,
    tags: null,
  },
  {
    row: 5,
    reason: "date-unreadable",
    date: null,
    amount: "-7.12",
    currency: null,
    description: "Хліб",
    balance: null,
    account: null,
    category: null,
    note: null,
    tags: null,
  },
];
const BOM = new RegExp("^\\uFEFF", "u");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe("IMP-14@import FR 4: a corrected error file is recognised by its header", () => {
  it("IMP-14@import FR 4: the file of either language is read as five columns, the batch id is the last column's, the neutralising apostrophe is off", () => {
    for (const locale of ["uk", "en"] as const) {
      const read = readCorrectedErrorFile(errorFileCsv(rows, { locale, batchId: BATCH }));
      expect(read?.batchId).toBe(BATCH);
      expect(text(read!.statement)).toBe(
        'Дата,Сума,Валюта,Опис,Залишок\r\n2026-04-15,-10.55,EUR,"=Кава, дві",100.00\r\n,-7.12,,Хліб,\r\n',
      );
    }
  });

  it("IMP-14@import FR 4: a semicolon file saved by a spreadsheet and a file without the BOM are recognised too", () => {
    const csv = text(errorFileCsv(rows, { locale: "uk", batchId: BATCH })).replace(BOM, "");
    const semi = csv.replaceAll(",", ";").replace('"=Кава; дві"', "'=Кава, дві");
    const read = readCorrectedErrorFile(new TextEncoder().encode(semi));
    expect(read?.batchId).toBe(BATCH);
  });

  it("IMP-14@import FR 4: an ordinary statement, an empty file and a file with another header go the ordinary way", () => {
    const ordinary = new TextEncoder().encode("Дата;Сума;Опис\r\n15.03.2026;5.00;Кава\r\n");
    expect(readCorrectedErrorFile(ordinary)).toBeNull();
    expect(readCorrectedErrorFile(new Uint8Array())).toBeNull();
    const short = new TextEncoder().encode("Номер рядка,Поле,Код причини,Причина,Дата,Сума\r\n");
    expect(readCorrectedErrorFile(short)).toBeNull();
  });

  it("IMP-14@import FR 4: a batch id that is missing, malformed or differs between rows names no batch", () => {
    const base = text(errorFileCsv(rows, { locale: "uk", batchId: BATCH })).replace(BOM, "");
    const bytes = (s: string) => new TextEncoder().encode(s);
    expect(readCorrectedErrorFile(bytes(base.replaceAll(BATCH, "not-a-batch-id")))?.batchId).toBeNull();
    expect(readCorrectedErrorFile(bytes(base.replaceAll(`,${BATCH}`, ",")))?.batchId).toBeNull();
    const mixed = base.replace(BATCH, "00000000-0000-4000-8000-0000000000b2");
    expect(readCorrectedErrorFile(bytes(mixed))?.batchId).toBeNull();
    expect(readCorrectedErrorFile(bytes(mixed))?.statement.length).toBeGreaterThan(0);
  });
});

describe("IMP-14@main-flows FR 1: the file with the four added columns", () => {
  it("IMP-14@main-flows FR 1: a file saved with the 10 columns of before is still read, with the batch id of its last column", () => {
    const old = `\uFEFFНомер рядка,Поле,Код причини,Причина,Дата,Сума,Валюта,Опис,Залишок,Ідентифікатор партії\r\n3,amount,unreadable,x,2026-04-15,-1.00,EUR,Кава,5.00,${BATCH}\r\n`;
    const read = readCorrectedErrorFile(new TextEncoder().encode(old));
    expect(read?.batchId).toBe(BATCH);
    expect(text(read!.statement)).toBe("Дата,Сума,Валюта,Опис,Залишок\r\n2026-04-15,-1.00,EUR,Кава,5.00\r\n");
  });
});
