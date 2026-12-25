import { describe, expect, it } from "vitest";
import { decodeText, detectEncoding } from "../domain/index.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-01@PoC FR 1 and IMP-02@PoC FR 10 (#2460): a short file that is valid UTF-8 is read as UTF-8, whatever its one
 * character outside ASCII. Every name, amount and date is invented.
 */
const utf8 = (text: string) => new TextEncoder().encode(text);
const file = (sign: string) =>
  `Date;Description;Amount (${sign});Currency\n2026-10-05;shop a;-600;EUR\n2026-10-06;shop b;-720;EUR\n`;

/** windows-1251 bytes of ASCII and the basic Cyrillic letters, «і» and «І». */
const cp1251 = (text: string) =>
  Uint8Array.from(Array.from(text), (c) => {
    const code = c.codePointAt(0)!;
    if (code < 128) return code;
    if (c === "і") return 0xb3;
    if (c === "І") return 0xb2;
    return code - 0x410 + 0xc0;
  });

describe("IMP-02@PoC FR 10: a currency sign in the column name of a short UTF-8 file (#2460)", () => {
  it.each([
    ["¥", file("¥")],
    ["₴", file("₴")],
    ["¥ with CRLF", file("¥").replaceAll("\n", "\r\n")],
    ["¥ with a BOM", `\ufeff${file("¥")}`],
  ])("IMP-02@PoC FR 10: «%s» beside rows in EUR is asked about", (_name, text) => {
    const events = parseStatement(
      utf8(text),
      {},
      {
        account: { currencies: ["EUR"], multiCurrency: false },
        today: "2026-12-25",
      },
    ).events.events;
    expect(events).toHaveLength(2);
    for (const e of events) expect(e.flags).toContain("currency-ambiguous");
  });
});

describe("IMP-01@PoC FR 1: the encoding of a short file (#2460)", () => {
  it.each(["¥", "₴", "£", "é", "📌"])("IMP-01@PoC FR 1: valid UTF-8 with only «%s» is UTF-8", (c) => {
    const bytes = utf8(file(c));
    const { chosen } = detectEncoding(bytes);
    expect(chosen.encoding).toBe("utf-8");
    expect(decodeText(bytes, chosen.encoding)).toBe(file(c));
  });

  it("IMP-01@PoC FR 1: the only such character across the end of the scored sample", () => {
    const head = "Date;Description;Amount\n";
    const line = "2026-10-05;shop;-6\n";
    const body = head + line.repeat(Math.floor((65535 - head.length) / line.length));
    const text = `${body}${"x".repeat(65535 - body.length)}¥;-6\n`;
    expect(utf8(text).indexOf(0xc2)).toBe(65535);
    expect(detectEncoding(utf8(text)).chosen.encoding).toBe("utf-8");
  });

  it.each([
    "Дата;Опис;Сума;Валюта\n05.10.2026;Крамниця Ні;-600;UAH\n",
    "Date;Description;Amount;Currency\n05.10.2026;Ні;-6;UAH\n",
  ])("IMP-01@PoC FR 1: a windows-1251 file is read as before", (text) => {
    expect(detectEncoding(cp1251(text)).chosen.encoding).toBe("windows-1251");
  });

  it("IMP-01@PoC FR 1, IMP-02@PoC FR 10: a cp866 «ЄВРО» is no character of four bytes", () => {
    const euro = [0xf2, 0x82, 0x90, 0x8e];
    const [before, after] =
      "Date;Description;Amount (|)\n2026-10-05;shop a;-600\n2026-10-06;shop b;-720\n".split("|");
    const bytes = Uint8Array.from([...utf8(before!), ...euro, ...utf8(after!)]);
    expect(detectEncoding(bytes).chosen.encoding).toBe("cp866");
    const { events } = parseStatement(
      bytes,
      {},
      { account: { currencies: ["UAH"], multiCurrency: false } },
    ).events;
    expect(events.map((e) => e.legs[0]?.currency)).toEqual([null, null]);
    for (const e of events) expect(e.flags).toContain("currency-missing");
  });

  it("IMP-01@PoC FR 1: a windows-1252 «£» is no UTF-8", () => {
    const bytes = Uint8Array.from(Array.from(file("£")), (c) => c.charCodeAt(0));
    expect(detectEncoding(bytes).chosen.encoding).not.toBe("utf-8");
  });
});
