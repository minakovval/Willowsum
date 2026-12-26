import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseStatement } from "./application/parse-statement.ts";
import { PARSE_ENGINE_VERSION } from "./index.ts";

/**
 * ENG-07@engine FR 15: a change of how a file is read raises the version of the engine. The readings of a fixed
 * synthetic set (the rows as events, the checks and each column's role) are pinned by their hash beside the version
 * the import records. When this fails: raise `PARSE_ENGINE_VERSION` and pin the new hash under it.
 */
const PINNED: Readonly<Record<string, string>> = {
  "27": "4a30dec0d439115b0af680c1f836b057b0fa6546672b8a09d08ed8e786a676f2",
};

const text = (lines: readonly string[]) => Buffer.from(lines.join("\r\n") + "\r\n", "utf8");

const SET = [
  text([
    "Вхідний залишок:;1000.00 EUR",
    "Дата;Сума;Опис",
    "15.03.2026;500.00;Зарплата ТОВ «Вигадка»",
    "20.03.2026;-60.00;Синтетична кав'ярня",
    "Кінцевий залишок:;1440.00 EUR",
  ]),
  text([
    "Date,Debit,Credit,Currency,Description,Balance",
    '01/04/2026,"1,234.50",,GBP,SYNTH SHOP,"8,765.50"',
    '13/04/2026,,"2,000.00",GBP,SYNTH SALARY,"10,765.50"',
    "14/04/2026,0.99,,GBP,SYNTH FEE,10764.51",
  ]),
  text([
    "Дата операції\tДетальний опис\tМКК\tСума в валюті картки (UAH)\tКомісія (UAH)\tЗалишок після операції",
    "02.05.2026 10:11:12\tСинтетичний ринок\t5411\t-250,75\t0,00\t749,25",
    "03.05.2026 09:00:00\tСинтетичне повернення\t5411\t50,25\t0,00\t799,50",
    "31.02.2026 09:00:00\tНеможлива дата\t5411\t-1,00\t0,00\t798,50",
  ]),
];

const reading = (bytes: Buffer) => {
  const { events, checks, analysis } = parseStatement(bytes);
  return { events, checks, roles: analysis.columns.map((c) => c.role.chosen.value) };
};

describe("ENG-07@engine FR 15: the version of the engine", () => {
  it("ENG-07@engine FR 15: the reading of the fixed synthetic set changes only together with the engine's version", () => {
    const hash = createHash("sha256")
      .update(JSON.stringify(SET.map(reading)))
      .digest("hex");
    expect(hash).toBe(PINNED[PARSE_ENGINE_VERSION]);
  });
});
