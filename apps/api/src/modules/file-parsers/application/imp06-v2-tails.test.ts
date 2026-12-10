import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

// A byte-order mark: the encoding of a short file without one is guessed, and non-Latin text may be guessed wrong.
const bytes = (lines: readonly string[]) => new TextEncoder().encode(`\uFEFF${lines.join("\n")}`);
const parse = (lines: readonly string[], statement = {}) => parseStatement(bytes(lines), {}, statement);

describe("IMP-06@PoC v2: dates in other calendars", () => {
  const HIJRI = ["Дата;Сума;Опис", "1447/01/01;-5,00;قهوة", "1447/01/02;-7,50;خبز"];

  it("IMP-06@PoC v2 AC10: the date 1447/01/01 of a file with the Arabic locale is 2025-06-26, the row is marked «Hijri calendar»", () => {
    const [first, second] = parse(HIJRI, { locale: "ar-SA", today: "2026-12-10" }).events.events;
    expect(first!.date).toBe("2025-06-26");
    expect(first!.flags).toContain("calendar-hijri");
    expect(first!.flags).not.toContain("date-unreadable");
    expect(first!.dateConfidence).toBeLessThanOrEqual(0.5);
    expect(second!.date).toBe("2025-06-27");
  });

  it("IMP-06@PoC v2 FR 10: a Persian date is converted with the warning «calendar converted»; the same year without a locale is not converted and says why", () => {
    const lines = ["Дата;Сума", "1404/01/01;-5,00", "1404/01/02;-7,50"];
    const [fa] = parse(lines, { locale: "fa" }).events.events;
    expect(fa!.date).toBe("2025-03-21");
    expect(fa!.flags).toContain("calendar-converted");
    // 1404 is a year of both calendars: without the locale no silent guess.
    const [none] = parse(lines).events.events;
    expect(none!.date).toBeNull();
    expect(none!.flags).toEqual(expect.arrayContaining(["calendar-ambiguous", "date-unreadable"]));
    expect(none!.flags).not.toContain("calendar-converted");
    const [ar] = parse(lines, { locale: "ar" }).events.events;
    expect(ar!.flags).toContain("calendar-hijri");
  });

  it("IMP-06@PoC v2 FR 10: Buddhist, Japanese-era and CJK dates are converted and warned; Gregorian ones carry no calendar flag", () => {
    const buddhist = parse(["Дата;Сума", "13/03/2568;-1,50", "14/03/2568;-2,50"]).events.events;
    expect(buddhist.map((e) => e.date)).toEqual(["2025-03-13", "2025-03-14"]);
    expect(buddhist[0]!.flags).toContain("calendar-converted");
    const era = parse(["Дата;Сума", "令和7年3月13日;-1,50", "令和7年3月14日;-2,50"]).events.events;
    expect(era.map((e) => e.date)).toEqual(["2025-03-13", "2025-03-14"]);
    expect(era[0]!.flags).toContain("calendar-converted");
    const cjk = parse(["Дата;Сума", "2025年3月13日;-1,50", "2025年3月14日;-2,50"]).events.events;
    expect(cjk[0]!.date).toBe("2025-03-13");
    const plain = parse(["Дата;Сума", "13.03.2025;-1,50", "14.03.2025;-2,50"]).events.events;
    expect(plain[0]!.flags.filter((f) => f.startsWith("calendar"))).toEqual([]);
  });

  it("IMP-06@PoC v2 FR 10: a converted date goes through the year check — a far year is still «implausible»", () => {
    const [row] = parse(["Дата;Сума", "13/03/2578;-1,50", "14/03/2578;-2,50"], { today: "2026-12-10" }).events
      .events;
    expect(row!.date).toBe("2035-03-13");
    expect(row!.flags).toEqual(expect.arrayContaining(["calendar-converted", "year-implausible"]));
    expect(row!.dateConfidence).toBeLessThanOrEqual(0.5);
  });
});

describe("IMP-06@PoC v2: numbers", () => {
  it("IMP-06@PoC v2 FR 11: non-Latin digits and separators are read in number and date cells only, a text cell stays as printed", () => {
    const lines = ["Дата;Сума;Опис", "۱۳.۰۳.۲۰۲۶;-١٬٢٣٤٫٥٠;٣ قهوة", "۱۴.۰۳.۲۰۲۶;-٥٫٠٠;خبز"];
    const [a, b] = parse(lines).events.events;
    expect(a!.date).toBe("2026-03-13");
    expect(a!.legs[0]!.amount).toBe("-1234.50");
    expect(b!.legs[0]!.amount).toBe("-5.00");
    // The description is text: its digits are not touched.
    expect(a!.description).toBe("٣ قهوة");
  });

  const THOUSANDS = [
    "Дата;Сума",
    "13.03.2026;-1,234",
    "14.03.2026;-5,678",
    "15.03.2026;-9,101",
    "16.03.2026;-2,345",
  ];

  it("IMP-06@PoC v2 FR 11: for a currency without fractional units, a hint, a header, the preamble, the script and the locale each make «1,234» thousands, in that order", () => {
    const amounts = (lines: readonly string[], statement = {}) =>
      parse(lines, statement).events.events.map((e) => e.legs[0]!.amount);
    // Without any hint the comma is the decimal one.
    expect(amounts(THOUSANDS)[0]).toBe("-1.234");
    expect(amounts(THOUSANDS, { fixedCurrency: "JPY" })[0]).toBe("-1234");
    expect(amounts(["Дата;Сума (KRW)", ...THOUSANDS.slice(1).map((l) => l)])[0]).toBe("-1234");
    expect(amounts(["Currency: VND", ...THOUSANDS])[0]).toBe("-1234");
    expect(
      amounts([
        "Дата;Сума;Опис",
        "13.03.2026;-1,234;コンビニ",
        "14.03.2026;-5,678;店",
        "15.03.2026;-9,101;店",
        "16.03.2026;-2,345;店",
      ])[0],
    ).toBe("-1234");
    expect(amounts(THOUSANDS, { locale: "ja-JP" })[0]).toBe("-1234");
    // The first hint decides: a currency with fractions named by the caller beats the locale and the header.
    expect(
      amounts(["Дата;Сума (KRW)", ...THOUSANDS.slice(1)], { fixedCurrency: "EUR", locale: "ko" })[0],
    ).toBe("-1.234");
  });

  it("IMP-06@PoC v2 FR 11: the script and the locale decide thousands only and never name the currency", () => {
    const [row] = parse(THOUSANDS, { locale: "ja-JP" }).events.events;
    expect(row!.currency).not.toBe("JPY");
    expect(row!.currency).toBeNull();
  });

  it("IMP-06@PoC v2 FR 11: without hints 4 or more «d,ddd» values, 75 % of them ending in 00, are thousands and marked «ambiguous integer»", () => {
    const lines = [
      "Дата;Сума",
      "13.03.2026;1,200",
      "14.03.2026;2,500",
      "15.03.2026;3,400",
      "16.03.2026;4,321",
    ];
    const parsed = parse(lines);
    expect(parsed.events.events.map((e) => e.legs[0]!.amount)).toEqual(["1200", "2500", "3400", "4321"]);
    expect(parsed.analysis.numbers!.flags).toContain("ambiguous-integer");
    // Three of five ending in 00 is under 75 %: the comma decimal is assumed.
    const under = parse([...lines, "17.03.2026;5,123"].map((l) => l.replace("3,400", "3,401")));
    expect(under.events.events[0]!.legs[0]!.amount).toBe("1.200");
  });
});

describe("IMP-06@PoC v2: trade journals", () => {
  const JOURNAL = [
    "Order ID;Date;Symbol;Side;Type;Qty;Price;Status",
    "1001;13.03.2026;AAPL;Buy;Limit;10;190,50;Filled",
    "1002;14.03.2026;MSFT;Sell;Market;5;410,00;Filled",
  ];

  it("IMP-06@PoC v2 AC12: an export of a broker's order journal gets «not a statement of money movements» on every row, confidence at most 0.45", () => {
    const { events } = parse(JOURNAL).events;
    expect(events).toHaveLength(2);
    for (const e of events) {
      expect(e.flags).toContain("not-cash-movement");
      expect(e.confidence).toBeLessThanOrEqual(0.45);
    }
  });

  it("IMP-06@PoC v2 FR 13: a trade table with a ticker, a quantity and a price, and a two-legged buy and sell table, are not statements either", () => {
    const table = parse([
      "Дата;Тікер;Кількість;Ціна",
      "13.03.2026;AAPL;10;190,50",
      "14.03.2026;MSFT;5;410,00",
    ]);
    expect(table.events.events.every((e) => e.flags.includes("not-cash-movement"))).toBe(true);
    const legs = parse([
      "Date;Buy amount;Buy price;Sell amount;Sell price",
      "13.03.2026;10;190,50;;",
      "14.03.2026;;;5;410,00",
    ]);
    expect(
      legs.events.events.every((e) => e.flags.includes("not-cash-movement") && e.confidence === 0.45),
    ).toBe(true);
  });

  it("IMP-06@PoC v2 FR 13: a bank statement is no journal and carries no mark or confidence", () => {
    const { events } = parse(["Дата;Сума;Опис", "13.03.2026;-5,00;Кава", "14.03.2026;-7,50;Хліб"]).events;
    for (const e of events) {
      expect(e.flags).not.toContain("not-cash-movement");
      expect(e.confidence).toBeUndefined();
    }
  });
});
