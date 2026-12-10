import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { parseStatement } from "./index.ts";

/**
 * IMP-02@PoC v2 FR 9, FR 10 (#1257 items 3, 4): an amount header that names the currency («Сума (RUR)») is
 * recognised under the feature flag `import.legacy-currencies`; the column's code is re-judged only with the flag.
 * Synthetic rows.
 */
const enc = (lines: readonly string[]) => new TextEncoder().encode(lines.join("\r\n"));
const parse = (lines: readonly string[], statement: StatementOptions = { legacyCurrencies: true }) =>
  parseStatement(enc(lines), {}, statement).events.events;

describe("IMP-02@PoC v2 FR 10: the amount header names the currency", () => {
  it("IMP-02@PoC v2 FR 10: «Сума (RUR)» reads its rows as RUB, the amount not converted", () => {
    const events = parse(["Дата;Сума (RUR);Опис", "01.03.2026;-1 500,00;Кава", "02.03.2026;-20,00;Хліб"]);
    expect(events.map((e) => [e.currency, e.legs[0]!.amount, e.flags])).toEqual([
      ["RUB", "-1500.00", []],
      ["RUB", "-20.00", []],
    ]);
  });

  it("IMP-02@PoC v2 FR 10: «Сума (HRK)» is marked from 2023 on the row's date, and not before", () => {
    const events = parse(["Дата;Сума (HRK);Опис", "01.03.2024;-75,00;Kava", "01.03.2022;-5,00;Kruh"]);
    expect(events[0]).toMatchObject({
      currency: "HRK",
      flags: ["currency-withdrawn"],
      currencyMark: { text: "HRK", candidates: ["EUR"] },
    });
    expect(events[1]).toMatchObject({ currency: "HRK", flags: [] });
  });

  it("IMP-02@PoC v2 FR 10: a header code the engine does not know stays «невідома валюта» with the flag on", () => {
    const events = parse(["Дата;Сума (XQZ);Опис", "01.03.2026;-1,00;Kava"]);
    expect(events[0]).toMatchObject({ currency: null, flags: ["currency-unknown"] });
  });

  it("IMP-02@PoC v2 FR 10: without the feature flag «Сума (RUR)» stays «невідома валюта» (the PoC behaviour)", () => {
    const events = parse(["Дата;Сума (RUR);Опис", "01.03.2026;-1 500,00;Кава"], {});
    expect(events[0]).toMatchObject({
      currency: null,
      flags: ["currency-unknown"],
      currencyMark: { text: "RUR", candidates: [] },
    });
  });
});

describe("IMP-02@PoC v2 FR 9: the currency column's code is re-judged only with the feature flag", () => {
  const filler = Array.from(
    { length: 12 },
    (_, i) => `${String(i + 1).padStart(2, "0")}.01.2022;-1,00;EUR;x`,
  );
  const rows = ["Дата;Сума;Валюта;Опис", ...filler, "05.03.2026;-10,00;;a", "06.03.2026;-10,00;eur;b"];

  it("IMP-02@PoC v2 FR 9: without the flag an empty cell takes the column's one code, as in the PoC", () => {
    const events = parse(rows, {});
    expect(events.slice(12).map((e) => [e.currency, e.flags])).toEqual([
      ["EUR", []],
      ["EUR", []],
    ]);
  });

  it("IMP-02@PoC v2 FR 9: with the flag the same file reads the same", () => {
    const events = parse(rows);
    expect(events.slice(12).map((e) => [e.currency, e.flags])).toEqual([
      ["EUR", []],
      ["EUR", []],
    ]);
  });

  it("IMP-02@PoC v2 FR 10: with the flag a column of one withdrawn code fills an empty cell judged on its own date", () => {
    const events = parse(["Дата;Сума;Валюта;Опис", "01.03.2024;-75,00;HRK;a", "02.03.2024;-5,00;;b"]);
    expect(events[1]).toMatchObject({ currency: "HRK", flags: ["currency-withdrawn"] });
  });
});
