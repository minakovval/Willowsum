// A blocking question always has a way out, and a pair of columns is one answer (ENG-06@engine, ENG-08@engine FR 2).
// Every file here is invented.
import { readFileSync } from "node:fs";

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

  it("ENG-04@engine edge case 1: rows that cross a new year are offered no single year for both", () => {
    const across = ["Date;Description;Amount", "30.12.;Kiosk;-4.50", "02.01.;Bakery;-2.10"];
    const field = open(answered(across), "year");
    expect(field?.variants.map(({ answers }) => answers.tables?.[1]?.year)).toEqual([2026, 2025]);
    expect(operations(withYear(across, 2026)).map(([date]) => date)).toEqual(["2025-12-30", "2026-01-02"]);
  });

  const years = (rows: readonly string[], uploadedOn: string) =>
    open(answered(["Date;Description;Amount", ...rows], uploadedOn), "year")?.variants.map(
      ({ answers }) => answers.tables?.[1]?.year,
    );

  it("ENG-04@engine edge case 1: rows from November to February cross a new year without December or January", () => {
    const rows = ["20.11.;Kiosk;-4.50", "28.11.;Bakery;-2.10", "15.02.;Refund;3.00", "20.02.;Kiosk;-7.00"];
    const dates = ["2025-11-20", "2025-11-28", "2026-02-15", "2026-02-20"];
    for (const [order, expected] of [
      [rows, dates],
      [[...rows].reverse(), [...dates].reverse()],
    ] as const) {
      expect(years(order, "2026-03-01")).toEqual([2026, 2025]);
      const taken = withYear(["Date;Description;Amount", ...order], 2026);
      expect(operations(taken).map(([date]) => date)).toEqual(expected);
    }
  });

  it("ENG-08@engine FR 2: a proven order of day and month tells which rows a year puts after the upload", () => {
    const rows = ["25.06.;Kiosk;-4.50", "05.11.;Bakery;-2.10", "28.06.;Refund;3.00"];
    expect(years(rows, "2026-08-01")).toEqual([2025]);
    const monthFirst = ["06.25.;Kiosk;-4.50", "11.05.;Bakery;-2.10", "06.28.;Refund;3.00"];
    expect(years(monthFirst, "2026-08-01")).toEqual([2025]);
  });

  it("ENG-08@engine FR 2: the twelfth of January is no December once the order is proven", () => {
    const rows = ["12.01.;Kiosk;-4.50", "15.01.;Bakery;-2.10", "18.01.;Refund;3.00"];
    expect(years(rows, "2026-06-01")).toEqual([2026, 2025]);
  });

  const ofTwo = (rows: readonly string[], uploadedOn: string, more = {}) =>
    read(
      ["Date;Posting date;Description;Amount", ...rows],
      { tables: { 1: { roles: { amount: 3, balance: null }, ...more } } },
      uploadedOn,
    );
  const yearsOfTwo = (rows: readonly string[], uploadedOn: string, more = {}) =>
    open(ofTwo(rows, uploadedOn, more), "year")?.variants.map(({ answers }) => answers.tables?.[1]?.year);

  it("ENG-04@engine edge case 1: rows of December posted in January are dated in two years", () => {
    const rows = ["29.12.;02.01.;Kiosk;-4.50", "30.12.;03.01.;Bakery;-2.10", "31.12.;04.01.;Cafe;-3.10"];
    expect(yearsOfTwo(rows, "2026-01-15")).toEqual([]);
    const dated = (more: object) =>
      operations(ofTwo(rows, "2026-01-15", { dateOrder: "dmy", year: 2026, ...more })).map(([date]) => date);
    expect(yearsOfTwo(rows, "2026-01-15", { dateOrder: "dmy" })).toEqual([2026, 2025]);
    expect(dated({ primaryDate: 0 })).toEqual(["2025-12-29", "2025-12-30", "2025-12-31"]);
    expect(dated({ primaryDate: 1 })).toEqual(["2026-01-02", "2026-01-03", "2026-01-04"]);
    const later = ["20.11.;15.02.;Kiosk;-4.50", "21.11.;16.02.;Bakery;-2.10"];
    expect(yearsOfTwo(later, "2026-03-01")).toEqual([2026, 2025]);
  });

  it("ENG-08@engine FR 2: two date columns of one year are offered it", () => {
    const rows = ["14.03.;16.03.;Kiosk;-4.50", "15.03.;17.03.;Bakery;-2.10"];
    expect(yearsOfTwo(rows, "2026-06-01")).toEqual([2026, 2025]);
  });

  it("ENG-08@engine FR 2: with the order open, a year only one order allows waits for the order", () => {
    const rows = ["02.11.;02.11.;Kiosk;-2.50", "30.12.;02.01.;Bakery;-3.50"];
    expect(yearsOfTwo(rows, "2026-01-03")).toEqual([]);
    // Read month first, 08.04. is after the upload: 2025 alone would hide the true 2026.
    const april = ["04.04.;04.04.;Kiosk;-2.50", "05.04.;08.04.;Bakery;-3.50"];
    expect(yearsOfTwo(april, "2026-04-09")).toEqual([]);
    expect(yearsOfTwo(april, "2026-04-09", { dateOrder: "dmy" })).toEqual([2026, 2025]);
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

  it("ENG-06@engine FR 11: each direction of the pair is a variant of its own, so neither is taken unseen", () => {
    const lines = [
      "Дата;Номер;Призначення;Дебет;Кредит",
      "28.10.2025;R1;Зарплата;;132190,08",
      "30.10.2025;R2;Кава;1297,44;",
      "03.11.2025;R3;Ліки;1477,44;",
      "18.11.2025;R4;Переказ;;6741,60",
      "Обороти;;;2774,88;138931,68",
    ];
    const pairs = open(read(lines), "amount")!
      .variants.map(({ answers }) => answers.tables![1]!)
      .filter(({ roles }) => typeof roles?.amount === "object");
    expect(pairs.map(({ direction }) => direction)).toEqual([
      [{ field: "table", value: "as-marked" }],
      [{ field: "table", value: "reversed" }],
    ]);
  });

  it("ENG-06@engine FR 11: columns filled together in most rows are offered as no pair", () => {
    const lines = [
      "Date;Text;Debit;Credit;Points",
      "02.03.2026;Kiosk;18,40;;7",
      "03.03.2026;Refund;;1500,00;3",
      "04.03.2026;Bakery;20,00;5,00;9",
      "25.03.2026;Cafe;7,00;60,00;1",
      "26.03.2026;Shop;8,00;61,00;2",
    ];
    const amounts = open(read(lines), "amount")!.variants.map(
      ({ answers }) => answers.tables![1]!.roles!.amount,
    );
    expect(amounts).toEqual([2, 3, 4]);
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

describe("the delimiter", () => {
  it("ENG-06@engine FR 1: only a delimiter that leads to operations or to a question is offered", () => {
    const lines = readFileSync(
      new URL("../../../../../import-corpus/files/id-db-cr-no-year.csv", import.meta.url),
      "utf8",
    ).split("\n");
    const reading = read(lines);
    expect(open(reading, "delimiter")?.variants).toEqual([{ answers: { delimiter: "," } }]);
    expect(reading.status.status).not.toBe("verified");
  });
});
