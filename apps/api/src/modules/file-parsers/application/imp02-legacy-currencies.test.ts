import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { recognizeCurrency } from "../domain/index.ts";
import { parseStatement } from "./index.ts";

/**
 * IMP-02@PoC v2 FR 9, FR 10, AC8: local currency names, withdrawn codes kept as printed and marked on the row's date,
 * RUR read as RUB. Synthetic rows shaped like a bank's CSV with a currency column.
 */
const enc = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\r\n"));
const parse = (lines: readonly string[], statement: StatementOptions = { legacyCurrencies: true }) =>
  parseStatement(enc(lines), {}, statement).events.events;
const filler = Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(2, "0")}.01.2022;-1,00;EUR;x`);

describe("IMP-02@PoC v2 FR 9: local names of currencies", () => {
  it("IMP-02@PoC v2 FR 9: «гривня» and «Schweizer Franken» are UAH and CHF, whatever the case; the symbols that several currencies print stay ambiguous", () => {
    const events = parse([
      "Дата;Сума;Валюта;Опис",
      ...filler,
      "05.03.2026;-10,00;гривня;a",
      "06.03.2026;-10,00;Schweizer  Franken;b",
      "07.03.2026;-10,00;ГРИВНІ;c",
      "08.03.2026;-10,00;$;d",
    ]);
    expect(events.slice(12).map((e) => [e.currency, e.flags])).toEqual([
      ["UAH", []],
      ["CHF", []],
      ["UAH", []],
      [null, ["currency-ambiguous"]],
    ]);
    expect(events[15]!.currencyMark).toEqual({
      text: "$",
      candidates: expect.arrayContaining(["USD", "CAD"]),
    });
  });

  it("IMP-02@PoC v2 FR 9: a name the engine does not know is «невідома валюта», never guessed", () => {
    const events = parse(["Дата;Сума;Валюта;Опис", ...filler, "05.03.2026;-10,00;Zlote Fantasia;a"]);
    expect(events[12]).toMatchObject({
      currency: null,
      flags: ["currency-unknown"],
      currencyMark: { text: "Zlote Fantasia", candidates: [] },
    });
  });

  it("IMP-02@PoC v2 FR 9: without the feature flag a local name stays «невідома валюта» (the PoC behaviour)", () => {
    const events = parse(["Дата;Сума;Валюта;Опис", ...filler, "05.03.2026;-10,00;гривня;a"], {});
    expect(events[12]).toMatchObject({ currency: null, flags: ["currency-unknown"] });
  });
});

describe("IMP-02@PoC v2 FR 10: withdrawn codes are kept as printed and marked with the date", () => {
  it("IMP-02@PoC v2 AC8: HRK from 2024 stays HRK with the mark «застарілий код, наступник EUR»; the amount is not converted", () => {
    const events = parse([
      "Дата;Сума;Валюта;Опис",
      "01.03.2024;-75,00;HRK;Kava",
      "02.03.2024;-5,00;HRK;Kruh",
    ]);
    expect(events[0]).toMatchObject({
      currency: "HRK",
      legs: [{ amount: "-75.00", currency: "HRK" }],
      currencyMark: { text: "HRK", candidates: ["EUR"] },
      flags: ["currency-withdrawn"],
    });
    expect(events[1]!.legs[0]).toEqual({ amount: "-5.00", currency: "HRK" });
  });

  it("IMP-02@PoC v2 FR 10: HRK before 2023 and BGN before 2026 were current codes — no mark; BGN from 2026 is marked", () => {
    const events = parse([
      "Дата;Сума;Валюта;Опис",
      "31.12.2022;-75,00;HRK;a",
      "01.01.2023;-75,00;HRK;b",
      "31.12.2025;-20,00;BGN;c",
      "01.01.2026;-20,00;BGN;d",
    ]);
    expect(events.map((e) => [e.currency, e.flags])).toEqual([
      ["HRK", []],
      ["HRK", ["currency-withdrawn"]],
      ["BGN", []],
      ["BGN", ["currency-withdrawn"]],
    ]);
    expect(events[3]!.currencyMark).toEqual({ text: "BGN", candidates: ["EUR"] });
  });

  it("IMP-02@PoC v2 FR 10: a row with a withdrawn code and no readable date is marked, never taken as current", () => {
    const events = parse(["Дата;Сума;Валюта;Опис", "??;-75,00;HRK;a", "02.03.2024;-1,00;HRK;b"]);
    expect(events[0]).toMatchObject({
      currency: "HRK",
      flags: expect.arrayContaining(["currency-withdrawn", "date-unreadable"]),
    });
  });

  it("IMP-02@PoC v2 FR 10: RUR is read as RUB and the amount is not converted", () => {
    const events = parse([
      "Дата;Сума;Валюта;Опис",
      "01.03.2026;-1 500,00;RUR;Кава",
      "02.03.2026;-20,00;RUR;Хліб",
    ]);
    expect(events.map((e) => [e.currency, e.legs[0]!.amount, e.flags])).toEqual([
      ["RUB", "-1500.00", []],
      ["RUB", "-20.00", []],
    ]);
  });

  it("IMP-02@PoC v2 FR 10: a withdrawn code on the original amount is marked too", () => {
    const events = parse([
      "Дата;Сума;Валюта;Сума у валюті операції;Валюта операції;Опис",
      "01.03.2024;-10,00;EUR;-75,00;HRK;Kava",
      "02.03.2024;-5,00;EUR;;;Kruh",
    ]);
    expect(events[0]).toMatchObject({ original: { currency: "HRK" }, flags: ["currency-withdrawn"] });
    expect(events[0]!.currencyMark).toEqual({ text: "HRK", candidates: ["EUR"] });
  });

  it("IMP-02@PoC v2 FR 10: without the feature flag HRK and RUR stay «невідома валюта» (the PoC behaviour)", () => {
    const events = parse(["Дата;Сума;Валюта;Опис", "01.03.2024;-75,00;HRK;a", "02.03.2024;-5,00;RUR;b"], {});
    expect(events.map((e) => [e.currency, e.flags])).toEqual([
      [null, ["currency-unknown"]],
      [null, ["currency-unknown"]],
    ]);
  });

  it("IMP-02@PoC v2 FR 10: recognizeCurrency judges a withdrawn code on the date it is given; ANG stays unknown", () => {
    const hint = { legacy: true } as const;
    expect(recognizeCurrency("HRK", { ...hint, date: "2022-12-31" })).toEqual({
      status: "code",
      code: "HRK",
      via: "iso",
    });
    expect(recognizeCurrency("HRK", { ...hint, date: "2023-01-01" })).toEqual({
      status: "code",
      code: "HRK",
      via: "iso",
      withdrawn: { successor: "EUR" },
    });
    expect(recognizeCurrency("ANG", { ...hint, date: "2024-01-01" })).toEqual({
      status: "unknown",
      mark: "ANG",
    });
  });
});
