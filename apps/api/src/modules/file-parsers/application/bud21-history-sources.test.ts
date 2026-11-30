import { describe, expect, it } from "vitest";
import { analyzeTable, isEmptyMark, looksLikeHistory, userAnalysisColumns } from "../domain/index.ts";
import { parseHistory } from "./parse-history.ts";

/**
 * BUD-21@PoC FR 27–29, FR 31 (part A): history files of different builds — the source of the date, the amount column
 * and its currency, the empty markers and the operation-type column. Every name, amount and label is synthetic.
 */
const csv = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\r\n") + "\r\n");
const two = (n: number) => String(n).padStart(2, "0");
/** The i-th day from 1 January 2025. */
const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000);
const iso = (i: number) => day(i).toISOString().slice(0, 10);
const dmy = (i: number) =>
  `${two(day(i).getUTCDate())}.${two(day(i).getUTCMonth() + 1)}.${day(i).getUTCFullYear()}`;
const skipped = (p: ReturnType<typeof parseHistory>, flag: "date-unreadable" | "amount-unreadable") =>
  p.rows.filter((r) => (flag === "date-unreadable" ? r.date === null : r.amount === null)).length;

/**
 * AC32: 1 000 rows; the date in «День», «Місяць», «Рік» and in «Дата і час», which holds only a time in 300 rows. The
 * unit test reads the table as text (a module's test does not reach into file-storage); the XLSX book of AC32 is read
 * in `test/bud21-history-sources.it.test.ts`.
 */
function partsBook(): Uint8Array {
  const lines = ["Дата і час;День;Місяць;Рік;Сума;Опис;Категорія"];
  for (let i = 0; i < 1000; i++)
    lines.push(
      [
        i % 10 < 3 ? "10:15:00" : `${iso(i)} 10:15:00`,
        day(i).getUTCDate(),
        day(i).getUTCMonth() + 1,
        day(i).getUTCFullYear(),
        `-${100 + (i % 7)},00`,
        `Синтетична крамниця ${i % 5}`,
        "Продукти",
      ].join(";"),
    );
  return csv(lines);
}

/** AC34: «Сума в гривнях» in every row, «Сума у валюті картки» in 600 (else «—»), «Залишок» and «Курс». */
function amountsFile(): Uint8Array {
  const lines = ["Дата;Залишок;Сума в гривнях;Сума у валюті картки;Курс;Опис;Категорія"];
  for (let i = 0; i < 1000; i++)
    lines.push(
      `${dmy(i)};${5000 + i},00;-${200 + (i % 9)},00;${i < 600 ? `-${5 + (i % 3)},00` : "—"};41,20;Кафе «Вигадка»;Кафе`,
    );
  return csv(lines);
}

describe("BUD-21@PoC FR 27: the source of the row's date", () => {
  it("BUD-21@PoC AC32: the date read in all 1 000 rows from «День», «Місяць», «Рік»; a question of two sources — the parts (1 000 rows) and «Дата і час» (700), each with examples; no row skipped for its date", () => {
    const p = parseHistory(partsBook());
    expect(p.rows).toHaveLength(1000);
    expect(skipped(p, "date-unreadable")).toBe(0);
    expect(p.rows[0]!.date).toBe("2025-01-01");
    expect(p.rows[999]!.date).toBe(iso(999));
    const q = p.dateSource!;
    expect(q.variants.map((v) => ({ columns: v.columns, headers: v.headers, rows: v.rows }))).toEqual([
      { columns: [2, 3, 4], headers: ["День", "Місяць", "Рік"], rows: 1000 },
      { columns: [1], headers: ["Дата і час"], rows: 700 },
    ]);
    expect(q.variants[0]!.examples[0]).toEqual({ cells: ["1", "1", "2025"], reads: "2025-01-01" });
    expect(q.variants[1]!.examples[0]).toEqual({ cells: ["2025-01-04 10:15:00"], reads: "2025-01-04" });
    // The engine's choice is preselected, not the user's.
    expect(q).toMatchObject({ system: [2, 3, 4], chosen: [2, 3, 4], user: false });
    // The source not chosen is neither the date nor a description; the chosen parts show the role «дата».
    expect(p.columns.slice(0, 4).map((c) => c.role.chosen.value)).toEqual(["ignore", "date", "date", "date"]);
    expect(p.missing).toEqual([]);
  });

  it("BUD-21@PoC AC33: the user picks «Дата і час» — the file is read again: 700 rows with a date, 300 skipped as «дату не прочитано»", () => {
    const p = parseHistory(partsBook(), {}, { dateSource: [1] });
    expect(p.dateSource).toMatchObject({ system: [2, 3, 4], chosen: [1], user: true });
    expect(p.rows.filter((r) => r.date !== null)).toHaveLength(700);
    expect(skipped(p, "date-unreadable")).toBe(300);
    expect(p.rows.find((r) => r.date === null)!.flags).toContain("date-unreadable");
    expect(p.columns[0]!.role.chosen.value).toBe("date");
  });

  it("BUD-21@PoC AC39: «Дата» and a separate «Час», empty in 120 of 500 rows — the date read in all 500 from «Дата», no question, no row skipped for the time", () => {
    const lines = ["Дата;Час;Сума;Опис;Категорія"];
    for (let i = 0; i < 500; i++) lines.push(`${dmy(i)};${i < 120 ? "" : "09:30"};-50,00;Пекарня;Хліб`);
    const p = parseHistory(csv(lines));
    expect(p.rows).toHaveLength(500);
    expect(p.rows.every((r) => r.date !== null)).toBe(true);
    expect(p.dateSource!.variants).toHaveLength(1);
    expect(p.dateSource!.variants[0]).toMatchObject({ columns: [1], headers: ["Дата"], rows: 500 });
  });

  it("BUD-21@PoC EC13: no column of a whole date, the day, month and year apart — the date is made of them, nothing missing", () => {
    const p = parseHistory(
      csv(["День;Місяць;Рік;Сума;Опис;Категорія", "5;3;2026;-10,00;Кава;Кафе", "6;3;2026;-12,00;Кава;Кафе"]),
    );
    expect(p.rows.map((r) => r.date)).toEqual(["2026-03-05", "2026-03-06"]);
    expect(p.missing).toEqual([]);
    expect(p.dateSource!.variants).toHaveLength(1);
  });

  it("BUD-21@PoC EC14: a part of the chosen source empty or an empty marker — the row is skipped as «дату не прочитано»", () => {
    const p = parseHistory(
      csv([
        "День;Місяць;Рік;Сума;Опис;Категорія",
        "5;3;2026;-10,00;Кава;Кафе",
        "6;N/A;2026;-12,00;Кава;Кафе",
        ";3;2026;-14,00;Кава;Кафе",
        "31;2;2026;-16,00;Кава;Кафе",
      ]),
    );
    expect(p.rows.map((r) => r.date)).toEqual(["2026-03-05", null, null, null]);
  });

  it("BUD-21@PoC FR 27: equal rows — the source of fewer columns, then the leftmost", () => {
    const lines = ["Дата операції;День;Місяць;Рік;Дата проведення;Сума;Опис;Категорія"];
    for (let i = 0; i < 4; i++)
      lines.push(`${dmy(i)};${day(i).getUTCDate()};1;2025;${dmy(i + 1)};-9,00;Кава;Кафе`);
    const p = parseHistory(csv(lines));
    expect(p.dateSource!.variants.map((v) => v.columns)).toEqual([[1], [5], [2, 3, 4]]);
    expect(p.dateSource!.chosen).toEqual([1]);
  });
});

describe("BUD-21@PoC FR 28: the amount column", () => {
  it("BUD-21@PoC AC34: «Сума в гривнях» chosen; a question of two — «Сума в гривнях» (1 000) and «Сума у валюті картки» (600); «Залишок» and «Курс» not among them; 1 000 rows read", () => {
    const p = parseHistory(amountsFile());
    const q = p.amountColumn!;
    expect(q.variants.map((v) => ({ header: v.header, rows: v.rows }))).toEqual([
      { header: "Сума в гривнях", rows: 1000 },
      { header: "Сума у валюті картки", rows: 600 },
    ]);
    expect(q).toMatchObject({ system: 3, chosen: 3, user: false });
    expect(p.columns[2]!.role.chosen.value).toBe("amount");
    expect(p.rows.filter((r) => r.amount !== null)).toHaveLength(1000);
    expect(p.rows[0]!.amount).toBe("-200.00");
  });

  it("BUD-21@PoC AC35: the user picks «Сума у валюті картки» — read again: 600 rows with an amount, 400 skipped as «суму не прочитано»", () => {
    const p = parseHistory(amountsFile(), {}, { amountColumn: 4 });
    expect(p.amountColumn).toMatchObject({ system: 3, chosen: 4, user: true });
    expect(p.columns[3]!.role.chosen.value).toBe("amount");
    expect(p.columns[2]!.role.chosen.value).toBe("ignore");
    expect(p.rows.filter((r) => r.amount !== null)).toHaveLength(600);
    expect(skipped(p, "amount-unreadable")).toBe(400);
    expect(p.rows[0]!.amount).toBe("-5.00");
  });

  it("BUD-21@PoC FR 28: equal rows — the column named as an amount, then the leftmost", () => {
    const p = parseHistory(
      csv(["Дата;Значення;Сума;Amount;Опис;Категорія", "01.03.2026;-1,00;-2,00;-3,00;Кава;Кафе"]),
    );
    expect(p.amountColumn!.variants.map((v) => v.column)).toEqual([3, 4, 2]);
    expect(p.amountColumn!.chosen).toBe(3);
  });

  it("BUD-21@PoC EC16: one amount column and one date source — no question, the columns with their roles", () => {
    const p = parseHistory(csv(["Дата;Сума;Опис;Категорія", "01.03.2026;-10,00;Кава;Кафе"]));
    expect(p.dateSource!.variants).toHaveLength(1);
    expect(p.amountColumn!.variants).toHaveLength(1);
    expect(p.columns.map((c) => c.role.chosen.value)).toEqual(["date", "amount", "description", "category"]);
  });

  it("BUD-21@PoC AC41: no currency column, no mark in the cells — the currency is the code in «Сума, EUR»; with a currency column «UAH» the column's", () => {
    const fromHeader = parseHistory(
      csv([
        'Дата;"Сума, EUR";Опис;Категорія',
        "01.03.2026;-30.00;Shell;Авто",
        "02.03.2026;-70.00;Shell;Авто",
      ]),
    );
    expect(fromHeader.amountColumn!.variants[0]).toMatchObject({ header: "Сума, EUR", currency: "EUR" });
    expect(fromHeader.rows.map((r) => [r.currency, r.currencyFromHeader])).toEqual([
      ["EUR", true],
      ["EUR", true],
    ]);
    const fromColumn = parseHistory(
      csv([
        'Дата;"Сума, EUR";Валюта;Опис;Категорія',
        "01.03.2026;-30.00;UAH;Shell;Авто",
        "02.03.2026;-70.00;UAH;Shell;Авто",
      ]),
    );
    expect(fromColumn.rows.map((r) => [r.currency, r.currencyFromHeader])).toEqual([
      ["UAH", undefined],
      ["UAH", undefined],
    ]);
  });

  it("BUD-21@PoC EC20: the amount cell's own mark comes before the code in the column's name", () => {
    const p = parseHistory(
      csv([
        'Дата;"Сума, EUR";Опис;Категорія',
        "01.03.2026;-30.00 USD;Shell;Авто",
        "02.03.2026;-70.00;Shell;Авто",
      ]),
    );
    expect(p.rows.map((r) => [r.currency, r.currencyFromHeader])).toEqual([
      ["USD", undefined],
      ["EUR", true],
    ]);
  });
});

describe("BUD-21@PoC FR 29: empty markers", () => {
  it("BUD-21@PoC FR 29: a cell without a letter or a digit, or a «no value» word, is an empty marker", () => {
    for (const cell of ["—", "-", "–", "...", " * ", "N/A", "na", "Н/Д", " null ", "None", "TBD"])
      expect(isEmptyMark(cell), cell).toBe(true);
    for (const cell of ["", "0", "Авто", "n/a/b", "NAN", "-5"]) expect(isEmptyMark(cell), cell).toBe(false);
  });

  it("BUD-21@PoC AC36: 40 rows of «Авто» — 25 «Пальне», 6 «—», 5 «N/A», 4 «TBD»: the rows have the subcategory «Пальне» or none, never a marker", () => {
    const lines = ["Дата;Сума;Опис;Категорія;Підкатегорія"];
    const subs = [
      ...Array(25).fill("Пальне"),
      ...Array(6).fill("—"),
      ...Array(5).fill("N/A"),
      ...Array(4).fill("TBD"),
    ];
    subs.forEach((s, i) => lines.push(`${dmy(i)};-40,00;АЗС ${i % 3};Авто;${s}`));
    const p = parseHistory(csv(lines));
    expect(p.rows).toHaveLength(40);
    expect(p.rows.filter((r) => r.subcategory === "Пальне")).toHaveLength(25);
    expect(p.rows.filter((r) => r.subcategory === null)).toHaveLength(15);
    expect(p.rows.every((r) => r.category === "Авто")).toBe(true);
  });

  it("BUD-21@PoC FR 29: an empty marker in the amount column skips the row as «суму не прочитано»; in the account, transfer and tags columns it is no value", () => {
    const p = parseHistory(
      csv([
        "Дата;Сума;Опис;Категорія;Переказ;Теги;Рахунок",
        "01.03.2026;-10,00;Кава;Кафе;—;N/A;-",
        "02.03.2026;—;Кава;Кафе;так;родина;Моно",
      ]),
    );
    expect(p.rows[0]).toMatchObject({ transferMark: null, tags: null, account: null, amount: "-10.00" });
    expect(p.rows[1]!.amount).toBeNull();
  });
});

describe("BUD-21@PoC FR 31: the operation-type column", () => {
  function typed(signed: boolean): Uint8Array {
    const lines = ["Дата;Сума;Опис;Категорія;Тип"];
    const add = (n: number, amount: string, category: string, type: string) => {
      for (let i = 0; i < n; i++)
        lines.push(`${dmy(lines.length)};${amount};Опис ${i % 4};${category};${type}`);
    };
    add(400, signed ? "-50,00" : "50,00", "Продукти", "Витрата");
    add(60, "900,00", "Зарплата", "Дохід");
    add(40, signed ? "-300,00" : "300,00", "", "Переказ");
    return csv(lines);
  }

  it("BUD-21@PoC AC42: amounts without a sign — «Витрата» (400), «Дохід» (60), «Переказ» (40) with what each means; expenses read negative, incomes positive, «Переказ» marks a transfer", () => {
    const p = parseHistory(typed(false));
    expect(p.columns[4]!.role.chosen.value).toBe("transfer-flag");
    expect(p.operationTypes).toEqual({
      column: 5,
      signed: false,
      values: [
        { value: "Витрата", count: 400, kind: "expense", bySign: false },
        { value: "Дохід", count: 60, kind: "income", bySign: false },
        { value: "Переказ", count: 40, kind: "transfer", bySign: false },
      ],
      more: false,
    });
    expect(new Set(p.rows.filter((r) => r.transferMark === "Витрата").map((r) => r.amount))).toEqual(
      new Set(["-50.00"]),
    );
    expect(new Set(p.rows.filter((r) => r.transferMark === "Дохід").map((r) => r.amount))).toEqual(
      new Set(["900.00"]),
    );
    expect(p.transfers.values.filter((v) => v.transfer).map((v) => v.value)).toEqual(["Переказ"]);
  });

  it("BUD-21@PoC AC43: the amounts have a negative one — the sign gives the direction, «Витрата» and «Дохід» do not", () => {
    const lines = ["Дата;Сума;Опис;Категорія;Тип", "01.03.2026;-50,00;Хліб;Продукти;Витрата"];
    lines.push("02.03.2026;20,00;Повернення;Продукти;Витрата", "03.03.2026;-5,00;Комісія;Банк;Дохід");
    const p = parseHistory(csv(lines));
    expect(p.operationTypes!.signed).toBe(true);
    expect(p.rows.map((r) => r.amount)).toEqual(["-50.00", "20.00", "-5.00"]);
  });

  it("BUD-21@PoC EC18: a value the engine places in no kind is a question, not counted for the direction", () => {
    const p = parseHistory(
      csv([
        "Дата;Сума;Опис;Категорія;Тип",
        "01.03.2026;50,00;Хліб;Продукти;Витрата",
        "02.03.2026;20,00;Щось;Продукти;Коригування балансу",
      ]),
    );
    expect(p.operationTypes!.values.find((v) => v.value === "Коригування балансу")!.kind).toBeNull();
    expect(p.rows.map((r) => r.amount)).toEqual(["-50.00", "20.00"]);
  });

  it("BUD-21@PoC FR 31: a «Тип» column of expenses and incomes only is the operation-type column too", () => {
    const p = parseHistory(
      csv([
        "Дата;Сума;Опис;Категорія;Тип",
        "01.03.2026;50,00;Хліб;Продукти;витрата",
        "02.03.2026;900,00;ЗП;Дохід;дохід",
      ]),
    );
    expect(p.operationTypes!.values.map((v) => v.kind)).toEqual(["expense", "income"]);
    expect(p.rows.map((r) => r.amount)).toEqual(["-50.00", "900.00"]);
    expect(p.transfers.values.every((v) => !v.transfer)).toBe(true);
  });

  it("BUD-21@PoC FR 2: in the statement wizard a bank's «Тип» of expenses and incomes alone is no sign of a history file", () => {
    const rows = [
      ["Дата", "Сума", "Опис", "Тип"],
      ["01.03.2026", "50,00", "Хліб", "витрата"],
      ["02.03.2026", "900,00", "ЗП", "дохід"],
    ];
    const columns = userAnalysisColumns(rows, 0, 0, analyzeTable(rows, 0, 0));
    expect(looksLikeHistory(columns)).toBe(false);
  });

  it("BUD-21@PoC EC19: amounts without a sign and no operation-type column — the sign as the engine read it, the user may invert it", () => {
    const file = csv([
      "Дата;Сума;Опис;Категорія",
      "01.03.2026;50,00;Хліб;Продукти",
      "02.03.2026;20,00;Сир;Продукти",
    ]);
    const p = parseHistory(file);
    expect(p.operationTypes).toBeNull();
    expect(p.rows.map((r) => r.amount)).toEqual(["50.00", "20.00"]);
    expect(parseHistory(file, {}, { sign: "invert" }).rows.map((r) => r.amount)).toEqual([
      "-50.00",
      "-20.00",
    ]);
  });

  it("BUD-21@PoC FR 31: a «Переказ» column of «так» is a transfer flag, no operation-type column", () => {
    const p = parseHistory(
      csv([
        "Дата;Сума;Опис;Категорія;Переказ",
        "01.03.2026;-50,00;Хліб;Продукти;",
        "02.03.2026;-9,00;Своя;;так",
      ]),
    );
    expect(p.operationTypes).toBeNull();
  });
});
