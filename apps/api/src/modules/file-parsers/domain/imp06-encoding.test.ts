import { describe, expect, it } from "vitest";
import { encodeSingleByte, utf16 } from "./bytes.test-helper.ts";
import { decodeText, detectEncoding, ENCODINGS } from "./index.ts";

const HEADER = "Дата операції;Сума;Валюта;Опис операції;Залишок (UAH)";
const ROWS = [
  "01.03.2026;-120,50;UAH;Кав'ярня «Зерно»;10 250,00",
  "02.03.2026;15 000,00;UAH;Заробітна плата за лютий;25 250,00",
  "03.03.2026;-845,10;UAH;Супермаркет, продукти та побутова хімія;24 404,90",
];
const TEXT = [HEADER, ...ROWS].join("\r\n");

describe("IMP-06@poc: the file's encoding", () => {
  it("IMP-06@poc AC12: a Windows-1251 CSV without BOM with Ukrainian headers is read as Windows-1251, without broken characters, with the alternatives scored (FLW-10@poc AC1)", () => {
    const bytes = encodeSingleByte(TEXT, "windows-1251");
    const result = detectEncoding(bytes);
    expect(result.chosen.encoding).toBe("windows-1251");
    expect(result.chosen.reason).toBe("content");
    const text = decodeText(bytes, result.chosen.encoding);
    expect(text).toBe(TEXT);
    expect(text).not.toMatch(/�/);
    // The alternatives: every other supported single-byte reading, scored lower, each with a live sample.
    const others = result.alternatives.map((a) => a.encoding);
    expect(others).toEqual(expect.arrayContaining(["windows-1252", "cp866", "koi8-u"]));
    for (const alternative of result.alternatives) {
      expect(alternative.score).toBeLessThan(result.chosen.score);
      expect(alternative.sample.length).toBeGreaterThan(0);
    }
    expect(result.chosen.sample).toBe(HEADER);
  });

  it("IMP-06@poc FR 8: a BOM decides the encoding", () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(TEXT)]);
    expect(detectEncoding(utf8).chosen).toMatchObject({ encoding: "utf-8", reason: "bom", score: 1 });
    expect(decodeText(utf8, "utf-8")).toBe(TEXT);
    for (const order of ["le", "be"] as const) {
      const bytes = utf16(TEXT, order, true);
      expect(detectEncoding(bytes).chosen).toMatchObject({ encoding: `utf-16${order}`, reason: "bom" });
      expect(decodeText(bytes, `utf-16${order}`)).toBe(TEXT);
    }
  });

  it("IMP-06@poc FR 1: every supported encoding without BOM is recognised from Ukrainian text", () => {
    const cases: [string, Uint8Array][] = [
      ["utf-8", new TextEncoder().encode(TEXT)],
      ["utf-16le", utf16(TEXT, "le", false)],
      ["utf-16be", utf16(TEXT, "be", false)],
      ["windows-1251", encodeSingleByte(TEXT, "windows-1251")],
      // CP866 has no «і» and no guillemets: the sample writes «ї» for it.
      ["cp866", encodeSingleByte(TEXT.replace(/«|»/g, '"').replace(/і/g, "ї"), "ibm866")],
      ["koi8-u", encodeSingleByte(TEXT.replace(/«|»/g, '"'), "koi8-u")],
    ];
    for (const [encoding, bytes] of cases)
      expect(detectEncoding(bytes).chosen.encoding, encoding).toBe(encoding);
    expect(ENCODINGS).toEqual([
      "utf-8",
      "utf-16le",
      "utf-16be",
      "windows-1251",
      "windows-1252",
      "cp866",
      "koi8-u",
    ]);
  });

  it("IMP-06@poc FR 1: Windows-1252 text (German headers) is read as Windows-1252", () => {
    const text =
      "Buchungstag;Empfänger;Verwendungszweck;Betrag (EUR);Währung\n02.03.2026;Bäckerei Müller;Brötchen;-3,50;EUR";
    const result = detectEncoding(encodeSingleByte(text, "windows-1252"));
    expect(result.chosen.encoding).toBe("windows-1252");
  });

  it.each([
    ["Arabic", "التاريخ;الوصف;المبلغ\n01.03.2026;مقهى الياسمين;-12,50\n02.03.2026;راتب شهر فبراير;5000,00"],
    ["Hebrew", "תאריך,תיאור,סכום\n01/03/2026,בית קפה,-12.50\n02/03/2026,משכורת,5000.00"],
    ["Hindi", "दिनांक,विवरण,राशि\n01/03/2026,किराना दुकान,-250.00\n02/03/2026,वेतन,50000.00"],
    ["Thai", "วันที่,รายการ,จำนวนเงิน\n01/03/2026,ร้านกาแฟ,-65.00\n02/03/2026,เงินเดือน,30000.00"],
    ["Chinese", "交易日期,摘要,金额\n2026-03-01,超市购物,-128.50\n2026-03-02,工资,8000.00"],
    ["Japanese", "取引日,摘要,金額\n2026/03/01,コンビニ,-540\n2026/03/02,給与,250000"],
    ["Korean", "거래일자,내용,금액\n2026-03-01,편의점,-4500\n2026-03-02,급여,3000000"],
    ["Greek", "Ημερομηνία;Περιγραφή;Ποσό\n01/03/2026;Καφετέρια;-3,50\n02/03/2026;Μισθοδοσία;1500,00"],
    ["Vietnamese", "Ngày,Diễn giải,Số tiền\n01/03/2026,Quà tặng ở chợ,-50000\n02/03/2026,Lương,9000000"],
    ["Turkish", "Tarih;Açıklama;Tutar\n01.03.2026;Şöförlük ücreti;-12,50\n02.03.2026;Maaş ödemesi;5000,00"],
    ["Portuguese", "Data;Histórico;Valor\n01/03/2026;Pão de Açúcar;-12,50\n02/03/2026;Salário;5000,00"],
  ])("IMP-06@poc FR 1, FR 8: %s UTF-8 without a BOM is read as UTF-8", (_script, text) => {
    const bytes = new TextEncoder().encode(text);
    const result = detectEncoding(bytes);
    expect(result.chosen).toMatchObject({ encoding: "utf-8", reason: "content", score: 1 });
    expect(decodeText(bytes, result.chosen.encoding)).toBe(text);
    // The other readings stay as alternatives, best first.
    const scores = result.alternatives.map((a) => a.score);
    expect(scores.length).toBeGreaterThan(0);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
  });

  it("IMP-06@poc FR 8: the UTF-8 check reads the whole file, past the scored sample", () => {
    const ascii = "Date,Description,Amount\n" + "01/03/2026,Coffee,-3.50\n".repeat(4000);
    expect(ascii.length).toBeGreaterThan(64 * 1024);
    const arabic = new TextEncoder().encode(`${ascii}02/03/2026,مقهى,-5.00\n`);
    expect(detectEncoding(arabic).chosen).toMatchObject({ encoding: "utf-8", score: 1 });
    // Valid in the sample, broken at the very end: not proven, so the readings are only scored.
    const broken = Uint8Array.from([...arabic, 0xd0]);
    expect(detectEncoding(broken).chosen.score).toBeLessThan(1);
  });

  it.each([
    ["windows-1251", "windows-1251", "Ні"],
    ["cp866", "ibm866", "так"],
    ["koi8-u", "koi8-u", "ні"],
  ])(
    "IMP-06@poc FR 8: a lone %s word that is valid UTF-8 by chance is not read as UTF-8",
    (encoding, label, word) => {
      const text = `Date,Description,Amount,Own transfer\n01/03/2026,Coffee,-3.50,${word}\n02/03/2026,Shop,-5.00,${word}\n`;
      const bytes = encodeSingleByte(text, label);
      const { chosen } = detectEncoding(bytes);
      expect(chosen.encoding).toBe(encoding);
      expect(decodeText(bytes, chosen.encoding)).toBe(text);
    },
  );

  it("IMP-06@poc FR 8: plain ASCII and UTF-16 without a BOM are not decided by the UTF-8 check", () => {
    const ascii = new TextEncoder().encode("Date,Description,Amount\n01/03/2026,Coffee,-3.50\n");
    expect(detectEncoding(ascii).chosen.encoding).toBe("utf-8");
    expect(detectEncoding(ascii).chosen.score).toBeLessThan(1);
    // The last character (U+A9C3) gives the bytes C3 A9: with the ASCII ones and their NULs the file is valid UTF-8 too.
    const text = "Дата;Сума\n01.03.2026;-10,00\n";
    const crafted = Uint8Array.from([...utf16(text, "le", false), 0xc3, 0xa9]);
    expect(detectEncoding(crafted).chosen.encoding).toBe("utf-16le");
  });

  it("IMP-06@poc FR 9: the same bytes always give the same answer", () => {
    const bytes = encodeSingleByte(TEXT, "windows-1251");
    expect(JSON.stringify(detectEncoding(bytes))).toBe(JSON.stringify(detectEncoding(bytes.slice())));
  });
});
