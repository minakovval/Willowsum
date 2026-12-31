// CMP-02@ds FR 16: the one date of a pasted text. Synthetic data only.
import { describe, expect, it } from "vitest";
import { findDateInPaste } from "./dateInput.ts";

const taken = (iso: string) => ({ kind: "taken", iso });

describe("CMP-02@ds: the date of a pasted text", () => {
  it.each([
    "2026-12-10",
    "10.12.2026",
    "10/12/2026",
    "10 грудня 2026",
    "10 груд. 2026 р.",
    "10 December 2026",
    "Dec 10, 2026",
    "Оплата до 10.12.2026 за рахунком № 48",
    "2026-12-10T12:30:00, повторно 10.12.2026.",
  ])("CMP-02@ds AC27: «%s» is 10 December 2026", (text) => {
    expect(findDateInPaste(text)).toEqual(taken("2026-12-10"));
  });

  it("CMP-02@ds AC28: «03/04/2026» is read as the field writes a date: the day first", () => {
    expect(findDateInPaste("03/04/2026")).toEqual(taken("2026-04-03"));
  });

  it.each(["з 01.12.2026 по 31.12.2026", "Договір № 48", "сьогодні", "12/27", "10.12.26 р."])(
    "CMP-02@ds AC29: «%s» has not one date: nothing is guessed",
    (text) => {
      expect(findDateInPaste(text)).toEqual({ kind: "none" });
    },
  );

  it.each([
    "від 10.12.2026. Сплатити до 20 грудня",
    "з 01.12.2026 по 31.12.26",
    "01.12.2026 - 31.12",
    "1-15 грудня 2026",
    "з 1 по 15 грудня 2026",
    "1–15 December 2026",
    "з 1-го по 15 грудня 2026",
    "10.12.2026, сплатити до December 20",
    "10.12.2026 та 10.12.27",
    "1, 15 грудня 2026",
    "1 та 15 грудня 2026",
    "10, 15, 20 грудня 2026",
    "10/15 грудня 2026",
    "10 and 20 December 2026",
    "1. - 15. грудня 2026",
    "Сума 48,00. 1-15 грудня 2026",
    "5 до 10 грудня 2026",
    "від 10.12.2026, сплатити до 20-12-2026",
    "від 10.12.2026, сплатити до 20. 12. 2026",
    "від 10.12.2026, сплатити до 20 12 2026",
    "від 10.12.2026, сплатити до 2026/12/20",
    "від 10.12.2026, сплатити до 2026.12.20",
    "від 10.12.2026, сплатити до 20-12-26",
    "від 10.12.2026, сплатити до 20122026",
    "від 10.12.2026, сплатити до 20/12",
    "від 10.12.2026, сплатити до 12/20",
    "від 10.12.2026, сплатити до 20-12",
    "від 10.12.2026, сплатити до 20.9",
    "від 10.12.2026, сплатити до 20-го грудня",
    "від 10.12.2026, сплатити до «20» грудня",
    "від 10.12.2026, сплатити до 20-го",
    "від 10.12.2026, сплатити до 20 числа",
    "10.12.2026, termin 20 grudnia 2026",
    "10.12.2026, до 20.XII.2026",
    "Issued 10 December 2026, due 20th December 2026",
    "Issued 10 December 2026, due 20th of December",
    "Issued 10 December 2026, due the 20th",
    "Issued 10 December 2026, due December 20th",
    "Issued 10.12.2026, due 20-Dec-2026",
    "з 10.12.2026 по 15",
    "10.12.2026-15",
    "10 грудня 2026 р. - 15",
    "10.12.2026, 15",
    "10.12.2026/2027",
  ])("CMP-02@ds AC29: «%s» has a second date or a span: nothing is guessed (FR 16)", (text) => {
    expect(findDateInPaste(text)).toEqual({ kind: "none" });
  });

  it.each([
    "10.12.2026, тобто 10 грудня",
    "Рахунок № 48 до 10.12.2026",
    "№ 48 - 10.12.2026",
    "10.12.2026, ставка 1.10 %, сума 12.10 €",
    "№ 48, 10.12.2026",
    "Рахунок 48, 10.12.2026",
    "Договір № 5/12 від 10.12.2026",
    "Договір № 10-12 від 10.12.2026",
    "10.12.2026 до 15:00",
    "10.12.2026 12:30",
    "10.12.2026 - 48,00 €",
    "10.12.2026 - 12,00 €",
    "10.12.2026 до 15 €",
    "10 December 2026 (the 10th)",
    "Оплата до 10 грудня 2026, договір № 48",
    "Оплата 10.12.2026, 2 квитки по 12,50 €",
    "Оплата 10.12.2026 протягом 3 днів",
    "1. 10.12.2026",
  ])("CMP-02@ds AC27: «%s» still has one date", (text) => {
    expect(findDateInPaste(text)).toEqual(taken("2026-12-10"));
  });

  it.each([
    ["31.02.2026", "31.02.2026"],
    ["до 31 лютого 2026", "31.02.2026"],
    ["2026-13-01", "01.13.2026"],
  ])("CMP-02@ds AC30: «%s» is a date that does not exist", (text, date) => {
    expect(findDateInPaste(text)).toEqual({ kind: "impossible", date });
  });

  it("CMP-02@ds AC30: «05.05.0019» is a year too old for the field, not a missing day", () => {
    expect(findDateInPaste("05.05.0019")).toEqual({ kind: "early", date: "05.05.0019" });
  });

  it("CMP-02@ds AC27: plain digits are left to the field's own mask", () => {
    for (const text of ["10122026", "10.12", "1012"]) expect(findDateInPaste(text)).toBeNull();
  });
});
