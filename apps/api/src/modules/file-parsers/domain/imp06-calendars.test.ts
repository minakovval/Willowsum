import { describe, expect, it } from "vitest";
import { hijriToIso, jalaliToIso, yearCalendar } from "./calendars.ts";
import { isTradeJournal } from "./detect.ts";
import { dateCell, latinDigits, numberCell, readDate, readNumber } from "./values.ts";
import { zeroDecimalSource } from "./zero-decimal.ts";

const read = (cell: string, locale?: string) => {
  const d = dateCell(cell);
  return d ? readDate(d, "ymd", locale) : null;
};

describe("IMP-06@PoC v2 FR 10: calendars", () => {
  it("IMP-06@PoC v2 FR 10: the Hijri date 1447/01/01 is 2025-06-26 by the Umm al-Qura table", () => {
    expect(hijriToIso(1447, 1, 1)).toBe("2025-06-26");
    expect(read("1447/01/01", "ar")).toBe("2025-06-26");
  });

  it("IMP-06@PoC v2 FR 10: the Umm al-Qura table runs from 1343/01/01 to 1500/12/30 and the tabular calendar covers the rest", () => {
    expect(hijriToIso(1343, 1, 1)).toBe("1924-08-02");
    expect(hijriToIso(1500, 12, 30)).toBe("2077-11-16");
    // Outside the table: the tabular civil calendar, 1 Muharram 1 = 622-07-19 (Gregorian).
    expect(hijriToIso(1, 1, 1)).toBe("0622-07-19");
    expect(hijriToIso(1501, 1, 1)).toBe("2077-11-17");
    // A day a month does not have is no date.
    expect(hijriToIso(1447, 13, 1)).toBeNull();
    expect(hijriToIso(1447, 2, 31)).toBeNull();
  });

  it("IMP-06@PoC v2 FR 10: Persian (Jalali) years 1300–1419 convert, a leap year has its 30th of Esfand", () => {
    expect(jalaliToIso(1404, 1, 1)).toBe("2025-03-21");
    expect(jalaliToIso(1403, 12, 30)).toBe("2025-03-20");
    expect(jalaliToIso(1404, 12, 30)).toBeNull();
    expect(jalaliToIso(1300, 1, 1)).toBe("1921-03-21");
    expect(jalaliToIso(1420, 1, 1)).toBeNull();
    expect(read("1404/01/01", "fa")).toBe("2025-03-21");
  });

  it("IMP-06@PoC v2 FR 10: a year both Persian and Hijri is converted only when the locale tells, otherwise it is not read", () => {
    expect(yearCalendar(1400)).toBe("ambiguous");
    expect(read("1400/01/01")).toBeNull();
    expect(read("1400/01/01", "fa")).toBe(jalaliToIso(1400, 1, 1));
    expect(read("1400/01/01", "ar")).toBe(hijriToIso(1400, 1, 1));
    // A year only one calendar has needs no locale.
    expect(read("1447/01/01")).toBe("2025-06-26");
    expect(read("1310/05/05")).toBe(jalaliToIso(1310, 5, 5));
  });

  it("IMP-06@PoC v2 FR 10: Buddhist, Minguo, Japanese-era, CJK, Korean and Vietnamese dates are converted", () => {
    expect(read("2568/01/02")).toBe("2025-01-02");
    expect(dateCell("民國114年1月2日")).toMatchObject({ calendar: "minguo" });
    expect(read("民國114年1月2日")).toBe("2025-01-02");
    expect(read("令和7年1月2日")).toBe("2025-01-02");
    expect(read("令和元年5月1日")).toBe("2019-05-01");
    expect(read("平成30年12月31日")).toBe("2018-12-31");
    expect(read("R7.1.2")).toBe("2025-01-02");
    expect(read("2025年1月2日")).toBe("2025-01-02");
    expect(read("2025년 1월 2일")).toBe("2025-01-02");
    expect(read("ngày 2 tháng 1 năm 2025")).toBe("2025-01-02");
    // A day that does not exist is no date, in any notation.
    expect(read("2025年2月30日")).toBeNull();
    expect(read("令和7年13月1日")).toBeNull();
  });
});

describe("IMP-06@PoC v2 FR 11: non-Latin digits and zero-decimal currencies", () => {
  it("IMP-06@PoC v2 FR 11: Arabic-Indic, Persian, Devanagari and full-width digits and separators are read in number and date cells", () => {
    expect(latinDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(latinDigits("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(latinDigits("०१२३४५६७८९")).toBe("0123456789");
    expect(latinDigits("０１２３４５６７８９")).toBe("0123456789");
    const n = numberCell("١٬٢٣٤٫٥٠")!;
    expect(readNumber(n, ".")!.value).toBe("1234.50");
    expect(read("۲۰۲۵/۰۱/۰۲")).toBe("2025-01-02");
    // Digits that are not Latin ones in other positions of a cell stay no number.
    expect(numberCell("١٢٣ كتاب")).toBeNull();
  });

  it("IMP-06@PoC v2 FR 11: the hints of a currency without fractional units speak in order: hint, header, preamble, script, locale", () => {
    const base = { headers: [], preamble: [], texts: [] };
    expect(zeroDecimalSource({ ...base, hint: "JPY" })).toBe("hint");
    // The hint is decisive: a currency with fractions beats a header naming JPY.
    expect(zeroDecimalSource({ ...base, hint: "EUR", headers: ["Сума (JPY)"], locale: "ja" })).toBeNull();
    expect(zeroDecimalSource({ ...base, headers: ["Сума (KRW)"], preamble: ["Currency: EUR"] })).toBe(
      "header",
    );
    expect(
      zeroDecimalSource({ ...base, headers: ["Сума (EUR)"], preamble: ["JPY"], locale: "ja" }),
    ).toBeNull();
    expect(zeroDecimalSource({ ...base, preamble: ["Currency: VND"], texts: ["Cửa hàng"] })).toBe("preamble");
    expect(zeroDecimalSource({ ...base, preamble: ["Currency: USD"], texts: ["コンビニ"] })).toBeNull();
    expect(zeroDecimalSource({ ...base, texts: ["コンビニ"], locale: "de" })).toBe("script");
    expect(zeroDecimalSource({ ...base, texts: ["편의점"] })).toBe("script");
    expect(zeroDecimalSource({ ...base, locale: "ko-KR" })).toBe("locale");
    expect(zeroDecimalSource({ ...base, texts: ["Shop"], locale: "de" })).toBeNull();
  });
});

describe("IMP-06@PoC v2 FR 13: trade journals", () => {
  it("IMP-06@PoC v2 FR 13: an order journal, a two-legged buy and sell table and an instrument table are journals; a statement is not", () => {
    expect(isTradeJournal(["Order ID", "Time", "Symbol", "Side", "Type", "Qty", "Price", "Status"])).toBe(
      true,
    );
    expect(isTradeJournal(["Дата", "Тікер", "Кількість", "Ціна"])).toBe(true);
    expect(isTradeJournal(["Date", "Buy amount", "Buy price", "Sell amount", "Sell price"])).toBe(true);
    expect(isTradeJournal(["Номер ордера", "Напрям", "Ціна"])).toBe(true);
    expect(isTradeJournal(["Дата", "Сума", "Валюта", "Опис"])).toBe(false);
    // A price or a quantity alone, or one «Buy/Sell» column, is no journal.
    expect(isTradeJournal(["Date", "Amount", "Price", "Description"])).toBe(false);
    expect(isTradeJournal(["Date", "Buy/Sell", "Amount"])).toBe(false);
    expect(isTradeJournal([])).toBe(false);
  });
});
