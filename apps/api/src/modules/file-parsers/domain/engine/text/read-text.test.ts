import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { utf16 } from "../../bytes.test-helper.ts";
import { numberCell, readNumber } from "../../values.ts";
import { stripInvisible } from "./clean.ts";
import { MAX_TEXT_BYTES, readText, tableRefusal, type FileText } from "./read-text.ts";
import { codeTable, SINGLE_BYTE_ENCODINGS, type SingleByteEncoding, type TextEncoding } from "./tables.ts";

/** A fabricated file in a single-byte code page (the reverse of its table). */
function encode(text: string, encoding: SingleByteEncoding): Uint8Array {
  const reverse = new Map(Array.from(codeTable(encoding), (code, b) => [code, b] as const));
  return Uint8Array.from(Array.from(text), (c) => {
    const b = reverse.get(c.codePointAt(0)!);
    if (b === undefined) throw new Error(`no byte for a character in ${encoding}`);
    return b;
  });
}
const utf8 = (text: string) => new TextEncoder().encode(text);

function read(bytes: Uint8Array, declared: string | null = null): FileText {
  const reading = readText(bytes, { declared });
  if (reading.kind !== "text") throw new Error(`refused: ${reading.reason}`);
  return reading;
}

/** Accepted silently with another text: no open field and no mark. */
const silentlyWrong = (reading: FileText, expected: string) =>
  reading.text !== expected && reading.basis !== "open" && reading.namesReadAs === null;

const statement = (...names: string[]) =>
  "Date;Payee;Amount\n" + names.map((name, i) => `0${i + 1}.03.2026;${name};-1${i}.50\n`).join("");

/** Names in a language of each encoding's region (ENG-01 AC 5). */
const REGIONS: Readonly<Record<SingleByteEncoding, readonly string[]>> = {
  "windows-1250": ["Żabka Łódź", "Księgarnia Świętokrzyska"],
  "windows-1251": ["Сільпо Київ", "Аптека Доброго Дня"],
  "windows-1252": ["Bäckerei Müller", "Café Señor España"],
  "windows-1253": ["Φαρμακείο Αθήνα", "Καφενείο Πλατεία"],
  "windows-1254": ["Şişli Fırın", "Çağdaş Eczanesi"],
  "windows-1257": ["Šiaulių vaistinė", "Žemaičių kepyklėlė"],
  "iso-8859-1": ["Boulangerie Crémière", "Fähre Göteborg"],
  "iso-8859-2": ["Żabka Łódź", "Księgarnia Świętokrzyska"],
  "iso-8859-5": ["Пятёрочка Москва", "Аптека Здоровье"],
  "iso-8859-7": ["Φαρμακείο Αθήνα", "Καφενείο Πλατεία"],
  "iso-8859-9": ["Şişli Fırın", "Çağdaş Eczanesi"],
  "iso-8859-15": ["Bœuf Français", "Crémerie Ursulé"],
  "koi8-u": ["Сільпо Київ", "Їдальня Ґанок"],
  "koi8-r": ["Пятерочка Москва", "Аптека Здоровье"],
  cp437: ["Bäckerei Müller", "Café Señor"],
  cp850: ["Padaria São João", "Farmácia Órfão"],
  cp852: ["Żabka Łódź", "Księgarnia Świętokrzyska"],
  cp866: ["Пятерочка Москва", "Аптека Здоровье"],
  cp1125: ["Сільпо Київ", "Їдальня Ґанок"],
  "mac-roman": ["Bäckerei Müller", "Café Señor"],
  "mac-centraleurope": ["Žabka Łódź", "Księgarnia Świętokrzyska"],
  "mac-cyrillic": ["Пятерочка Москва", "Аптека Здоровье"],
};

describe("ENG-01@engine: encoding and text of the file", () => {
  it("ENG-01@engine AC2: ASCII for 64 KiB, then Greek in UTF-8", () => {
    const text = statement("Shop").repeat(2000) + "Φαρμακείο Αθήνα;1.00\n";
    expect(utf8(text).indexOf(0xce)).toBeGreaterThan(64 * 1024);
    expect(read(utf8(text))).toMatchObject({ text, encoding: "utf-8", basis: "proof" });
  });

  it("ENG-01@engine AC3: a direction mark before an amount is removed for reading, the source stays", () => {
    const source = "\u200e1 250,00";
    const file = read(utf8(`Сума\n${source}\n`));
    expect(file.text).toContain(source);
    expect(readNumber(numberCell(stripInvisible(source))!, ",")?.value).toBe("1250.00");
    expect(stripInvisible("\ufeffa\u200bb\u202ec\u2066d")).toBe("abcd");
  });

  it("ENG-01@engine AC4: two readings with the same text of names, sums and dates ask nothing", () => {
    // Windows-1252 and 1254 both live and print the same names, sums and dates.
    const text = statement("Café Nord");
    const file = read(encode(text, "windows-1252"));
    expect(file.text).toBe(text);
    expect(file.basis).not.toBe("open");
    expect(file.alternatives).not.toContain("windows-1254");
  });

  it.each(SINGLE_BYTE_ENCODINGS)(
    "ENG-01@engine AC5: %s is read, asked or marked, never silently wrong",
    (encoding) => {
      for (const names of [
        REGIONS[encoding],
        REGIONS[encoding].map((name) => name.toUpperCase().replace("SS", "S")),
      ]) {
        const text = statement(...names);
        expect(silentlyWrong(read(encode(text, encoding)), text)).toBe(false);
      }
    },
  );

  it.each<[TextEncoding, Uint8Array]>([
    ["utf-8", utf8(statement("Сільпо"))],
    ["utf-8", Uint8Array.of(0xef, 0xbb, 0xbf, ...utf8(statement("Сільпо")))],
    ["utf-16le", utf16(statement("Сільпо"), "le", true)],
    ["utf-16be", utf16(statement("Сільпо"), "be", true)],
  ])("ENG-01@engine AC5: %s (with or without a mark) reads exactly", (encoding, bytes) => {
    expect(read(bytes)).toMatchObject({ text: statement("Сільпо"), encoding, basis: "proof" });
  });

  it("ENG-01@engine FR 3: Ukrainian and German names are read as their own pages", () => {
    for (const encoding of ["windows-1251", "windows-1252"] as const) {
      const text = statement(...REGIONS[encoding]);
      expect(read(encode(text, encoding))).toMatchObject({ text, encoding });
    }
  });

  it("ENG-01@engine FR 3: a differing currency sign or month beside figures is an open field", () => {
    expect(read(encode("Date;Payee;Amount\n5 März 2026;Jürgen;1\n", "windows-1252"))).toMatchObject({
      basis: "open",
    });
    expect(read(encode("Дата;Сума\n5 травня 2026;100 грн\n", "windows-1251"))).toMatchObject({
      basis: "open",
    });
    expect(read(encode("Date;Sum\n01.03.2026;12,50 £\n", "windows-1252"))).toMatchObject({ basis: "open" });
  });

  it("ENG-01@engine FR 3: invalid bytes, controls, mixed scripts and a letter among figures kill a reading", () => {
    // 0x81 has no text in Windows-1252 and is a letter in CP850: a dead page is never chosen.
    expect(read(Uint8Array.of(0x4d, 0x81, 0x6c, 0x6c, 0x65, 0x72)).encoding).not.toBe("windows-1252");
    const mixed = read(encode("Kафе Aптека Сільпо", "windows-1251"));
    expect(mixed.basis).toBe("open");
    // The no-break space between figures is «а» in CP866: that page is not offered.
    expect(read(encode("Café;1\u00a0250,00\n", "windows-1252")).alternatives).not.toContain("cp866");
  });

  it("ENG-01@engine FR 1, FR 3: control bytes kill every single-byte reading and a stray NUL is not UTF-16", () => {
    const cut = utf16(statement("Café Nord"), "le", false).subarray(0, -1);
    expect(read(cut).basis).toBe("open");
    expect(read(cut, "windows-1252").basis).toBe("open");
    const text = statement("Сільпо\0 Київ", "Аптека");
    const even = text.length % 2 ? `${text}\n` : text;
    expect(read(encode(even, "windows-1251"))).toMatchObject({
      text: even,
      encoding: "windows-1251",
      basis: "open",
    });
  });

  it("ENG-01@engine FR 1, FR 3: a control character in valid UTF-8, in UTF-16 or after a mark, is an open field", () => {
    for (const text of ["Дата;1\u00012\n", "Дата;1\u007f\n", "\ufeffДата;1\0\n"]) {
      expect(read(utf8(text))).toMatchObject({ encoding: "utf-8", basis: "open", namesReadAs: null });
    }
    expect(read(utf16("Дата;1\u00012\n", "le", true)).basis).toBe("open");
    expect(read(utf8("Дата;1\t2\r\n")).basis).toBe("proof");
  });

  it.each<[string, SingleByteEncoding, string | null]>([
    ["5 мая 2026;-1.50", "windows-1251", null],
    ["5 грудня 2026;-1.50", "windows-1251", null],
    ["5 únor 2026;-1.50", "cp852", null],
    ["5 únor 2026;-1.50", "cp852", "windows-1252"],
    ["5. říjen;-1.50", "mac-centraleurope", null],
    ["Kraków;-321.50 zł", "windows-1250", "windows-1252"],
    // A no-break space is a letter in another reading: it must not hide the month or the currency.
    ["5-го\u00a0травня 2026;-1.50", "windows-1251", "windows-1252"],
    ["5 грудня\u00a0Shop;-1.50", "windows-1251", null],
    ["Воскресенье\u00a0декабря 5;-1.50", "windows-1251", "windows-1252"],
    ["Café Nord;1\u00a0250,00\u00a0zł", "cp852", null],
  ])("ENG-01@engine FR 3: «%s» in %s, declared %s, is an open field", (row, encoding, declared) => {
    expect(read(encode(`Date;Payee;Sum\n${row}\n`, encoding), declared).basis).toBe("open");
  });

  it.each(["constructor", "__proto__"])("ENG-01@engine FR 5: an unknown declared name «%s»", (declared) => {
    expect(read(utf8("a;1\n"), declared)).toMatchObject({ text: "a;1\n", contradictsDeclared: true });
  });

  it("ENG-01@engine AC8: XML declares windows-1252, the bytes are UTF-8", () => {
    const file = read(utf8("<v>Сільпо</v>"), "windows-1252");
    expect(file).toMatchObject({ encoding: "utf-8", text: "<v>Сільпо</v>", contradictsDeclared: true });
  });

  it("ENG-01@engine FR 1, FR 5: the declared encoding decides before statistics; a dead one is contradicted", () => {
    const text = statement(...REGIONS["windows-1250"]);
    expect(read(encode(text, "windows-1250"), "cp1250")).toMatchObject({
      text,
      basis: "strong",
      namesReadAs: null,
    });
    expect(read(encode(text, "windows-1250"), "utf-8").contradictsDeclared).toBe(true);
    expect(read(encode("a;€\n", "windows-1252"), "ISO-8859-1").contradictsDeclared).toBe(true);
  });

  it("ENG-01@engine FR 4, edge case 1: an ASCII file asks nothing", () => {
    const file = read(utf8(statement("Shop")), "windows-1252");
    expect(file).toMatchObject({
      basis: "proof",
      alternatives: [],
      namesReadAs: null,
      contradictsDeclared: false,
    });
  });

  it("ENG-01@engine FR 3, edge case 2: «España» lives in Windows-1252 and 1250: a mark, no card", () => {
    const text = statement("España");
    const file = read(encode(text, "windows-1252"));
    expect(file).toMatchObject({ text, basis: "strong", namesReadAs: "windows-1252" });
    expect(file.alternatives).toContain("windows-1250");
  });

  it("ENG-01@engine FR 7, edge case 3: UTF-32 is refused as an unsupported encoding", () => {
    const wide = (bom: number[], le: boolean) =>
      Uint8Array.from([
        ...bom,
        ...Array.from("a;1\n", (c) => c.charCodeAt(0)).flatMap((c) => (le ? [c, 0, 0, 0] : [0, 0, 0, c])),
      ]);
    const refused = { kind: "refused", reason: "unsupported-encoding" };
    for (const bytes of [
      wide([0xff, 0xfe, 0, 0], true),
      wide([0, 0, 0xfe, 0xff], false),
      wide([], true),
      wide([], false),
    ]) {
      expect(readText(bytes)).toStrictEqual(refused);
    }
  });

  it("ENG-01@engine FR 7: EBCDIC and a file over 100 MiB are refused; table ceilings have reasons", () => {
    // «DATE;100» in CP037.
    const ebcdic = Uint8Array.from([0xc4, 0xc1, 0xe3, 0xc5, 0x40, 0x5e, 0x40, 0xf1, 0xf0, 0xf0, 0x25]);
    expect(readText(ebcdic)).toMatchObject({ reason: "unsupported-encoding" });
    expect(readText(new Uint8Array(MAX_TEXT_BYTES + 1))).toStrictEqual({
      kind: "refused",
      reason: "too-large",
    });
    expect(tableRefusal({ rows: 100_001, columns: 1, cells: 1 })).toBe("too-many-rows");
    expect(tableRefusal({ rows: 1, columns: 513, cells: 1 })).toBe("too-many-columns");
    expect(tableRefusal({ rows: 1, columns: 1, cells: 10_000_001 })).toBe("too-many-cells");
    expect(tableRefusal({ rows: 100_000, columns: 100, cells: 10_000_000 })).toBeNull();
  });

  it("ENG-01@engine FR 3, edge case 4: U+FFFD with no other reading marks the row, no question", () => {
    const file = read(utf8("a;1\nb\ufffd\ufffd;2\nc;3\n\ufffd;4"));
    expect(file).toMatchObject({ basis: "proof", replacementLines: [2, 4] });
    // Line ends of a lone CR count too.
    expect(read(utf8("a;1\rb\ufffd;2\rc\ufffd\ufffd;3\r")).replacementLines).toEqual([2, 3]);
  });

  it.each(["le", "be"] as const)("ENG-01@engine FR 1, edge case 5: UTF-16%s without a mark", (order) => {
    const text = statement("Сільпо Київ");
    expect(read(utf16(text, order, false))).toMatchObject({
      text,
      encoding: `utf-16${order}`,
      basis: "proof",
    });
  });

  it("ENG-01@engine FR 3: a declared encoding that statistics doubt carries the names mark", () => {
    const text = statement("Főnix Bőrdíszmű", "Erdő és Mező");
    const file = read(encode(text, "windows-1250"), "windows-1252");
    expect(file).toMatchObject({ encoding: "windows-1252", basis: "strong", namesReadAs: "windows-1252" });
    expect(file.alternatives).toContain("windows-1250");
  });

  it("ENG-01@engine FR 1, FR 3: short Cyrillic that is also valid UTF-8 is never a silent proof", () => {
    const file = read(encode("Date;Paid;Sum\n01.03.2026;Ні;-1.50\n", "windows-1251"));
    expect(file).toMatchObject({ encoding: "utf-8", basis: "strong", namesReadAs: "utf-8" });
    expect(file.alternatives).toContain("windows-1251");
    for (const text of ["Café;1\n", "a;£5\n", "ŁÓDŹ;1\n", "₦5\n"]) {
      expect(read(utf8(text))).toMatchObject({ text, basis: "proof", namesReadAs: null });
    }
  });

  it("ENG-01@engine FR 1, FR 3: a cut UTF-16 file with zero bytes left in its text is an open field", () => {
    expect(read(utf16("Date;Sum\n", "le", false).subarray(0, 17)).basis).toBe("open");
  });

  it("ENG-01@engine FR 3: a lone pound sign previews as a pound sign", () => {
    expect(read(encode("Balance;£4,796.57\n", "windows-1252")).text).toContain("£4,796.57");
  });

  // The repository's own synthetic corpus, not the 155-file comparison set of AC 1.
  it("ENG-01@engine FR 1–FR 3: no file of the synthetic corpus is silently read with another text", () => {
    const folder = new URL("../../../../../../import-corpus/files/", import.meta.url);
    const pages: Readonly<Record<string, string>> = {
      cp1250: "windows-1250",
      cp1251: "windows-1251",
      cp1253: "windows-1253",
      cp1254: "windows-1254",
      "1252": "windows-1252",
      cp866: "ibm866",
      koi8u: "koi8-u",
    };
    let checked = 0;
    for (const name of readdirSync(folder)) {
      const page = Object.entries(pages).find(([mark]) => name.includes(mark))?.[1];
      if (!page || name.endsWith(".json")) continue;
      const bytes = readFileSync(new URL(name, folder));
      const expected = new TextDecoder(page).decode(bytes);
      expect({ name, wrong: silentlyWrong(read(bytes), expected) }).toStrictEqual({ name, wrong: false });
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(7);
    // Greek capitals are not read as Cyrillic.
    expect(read(readFileSync(new URL("gr-cp1253.csv", folder))).encoding).toBe("windows-1253");
  });
});
