// A blocking question always has a way out, and a pair of columns is one answer (ENG-06@engine, ENG-08@engine FR 2).
// Every file here is invented.
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../adapters/excel/unzip.ts";
import { readEngineFile } from "./read-engine-file.ts";
import type { EngineAnswers, EngineReading } from "./types.ts";

const read = (
  lines: readonly string[],
  answers: EngineAnswers = {},
  uploadedOn = "2026-11-01",
): EngineReading =>
  readEngineFile(
    new TextEncoder().encode(lines.join("\n")),
    { uploadedOn, account: { id: "acc-1", currency: "UAH", holds: "money" } },
    answers,
    zlibUnzip,
  );
const open = (reading: EngineReading, field: string) =>
  reading.open.find((item) => item.blocks && item.field === field);
const operations = (reading: EngineReading) =>
  reading.tables.flatMap((table) => table.operations).map(({ date, amount }) => [date, amount]);

describe("dates", () => {
  it("ENG-06@engine FR 3: dates with a trailing dot are read as dates", () => {
    const lines = [
      "Dátum;Közlemény;Összeg",
      "2025.10.28.;Fizetés;150000",
      "2025.10.30.;Kávézó;-1200",
      "2025.11.03.;Patika;-1400",
    ];
    const reading = read(lines, open(read(lines), "amount")!.variants[0]!.answers);
    expect(operations(reading)).toEqual([
      ["2025-10-28", "150000"],
      ["2025-10-30", "-1200"],
      ["2025-11-03", "-1400"],
    ]);
  });
});

describe("the year of dates that print none", () => {
  const lines = [
    "Date;Description;Amount",
    "14.03.;Kiosk;-4.50",
    "15.03.;Bakery;-2.10",
    "16.03.;Refund;3.00",
  ];

  // The amount is asked first: the day column reads as figures too.
  const answered = (file: readonly string[], uploadedOn?: string) =>
    read(file, open(read(file), "amount")!.variants[0]!.answers, uploadedOn);
  const withYear = (file: readonly string[], year: number) => {
    const given = open(read(file), "amount")!.variants[0]!.answers;
    return read(file, { tables: { 1: { ...given.tables![1], year } } });
  };

  it("ENG-08@engine FR 2: offers the upload's year and the one before, and a year taken dates the rows", () => {
    const field = open(answered(lines), "year");
    expect(field?.variants.map(({ answers }) => answers.tables?.[1]?.year)).toEqual([2026, 2025]);
    const taken = withYear(lines, field!.variants[1]!.answers.tables![1]!.year!);
    expect(operations(taken).map(([date]) => date)).toEqual(["2025-03-14", "2025-03-15", "2025-03-16"]);
  });

  it("ENG-08@engine FR 2: a year that would date a row after the upload is not offered", () => {
    const field = open(answered(lines, "2026-02-01"), "year");
    expect(field?.variants.map(({ answers }) => answers.tables?.[1]?.year)).toEqual([2025]);
  });

  it("ENG-08@engine FR 2: rows that cross a new year are offered no single year", () => {
    const across = ["Date;Description;Amount", "30.12.;Kiosk;-4.50", "02.01.;Bakery;-2.10"];
    expect(open(answered(across), "year")?.variants).toEqual([]);
  });
});

describe("a debit and a credit column", () => {
  it("ENG-06@engine FR 1, FR 11: both columns are taken by one variant", () => {
    const lines = [
      "Дата;Номер документа;Контрагент;Призначення платежу;Дебет;Кредит",
      "28.10.2025;REF20251028195615;Зірка;Зарплата;;132190,08",
      "30.10.2025;REF20251030191802;Кав'ярня;Кава;1297,44;",
      "03.11.2025;REF20251103174012;Аптека;Ліки;1477,44;",
      "03.11.2025;REF20251103174407;Водоканал;Послуги;4164,00;",
      "18.11.2025;REF20251118084145;Олена;Переказ;;6741,60",
      "25.11.2025;REF20251125080350;Маркет;Повернення;;1415,52",
      "Обороти;;;;6938,88;140347,20",
    ];
    const variants = open(read(lines), "amount")?.variants ?? [];
    expect(variants[0]?.answers.tables?.[1]?.roles).toMatchObject({ amount: { out: 4, in: 5 } });
    const taken = read(lines, variants[0]!.answers);
    expect(taken.open.filter(({ blocks }) => blocks)).toEqual([]);
    expect(operations(taken).map(([, amount]) => amount)).toEqual([
      "132190.08",
      "-1297.44",
      "-1477.44",
      "-4164",
      "6741.6",
      "1415.52",
    ]);
  });
});

describe("a running total of spending", () => {
  it("ENG-06@engine FR 4: no answer about one row lets the others through as money in", () => {
    const lines = [
      "Дата;На що;Сума;Разом",
      "28.10.2025;Маркет;1000,00;1000,00",
      "30.10.2025;Кава;200,00;1200,00",
      "03.11.2025;Аптека;300,00;1500,00",
    ];
    const given = [{ tables: { 1: { recordClasses: [{ record: 1, value: "operation" as const }] } } }, {}];
    for (const answers of given) {
      const direction = read(lines, answers).open.filter(({ field }) => field === "direction");
      expect(direction.flatMap(({ variants }) => variants)).toEqual([]);
    }
  });
});

describe("a sign printed only beside money in", () => {
  it("ENG-06@engine FR 4: with a balance, one answer about the first row closes the question", () => {
    let balance = 5000;
    const amounts = [-20, -27, 34, -41, -48, 55, -62, -69];
    const lines = [
      "Date,Description,Type,Amount,Balance",
      ...amounts.map((amount, index) => {
        balance += amount;
        const printed = `${amount > 0 ? "+" : ""}${Math.abs(amount)}.00`;
        const type = index % 2 ? "Payment" : "Transfer";
        return `2026-05-0${index + 1},Sample ${index},${type},${printed},${balance}.00`;
      }),
    ];
    const field = open(read(lines), "direction");
    expect(field?.variants).toHaveLength(2);
    const reading = read(lines, field!.variants[0]!.answers);
    expect(reading.open.filter((item) => item.blocks)).toEqual([]);
    expect(operations(reading).map(([, amount]) => amount)).toEqual(amounts.map(String));
  });
});
