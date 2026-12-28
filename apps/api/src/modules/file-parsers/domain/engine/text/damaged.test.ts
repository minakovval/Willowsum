// Damaged and unusual text (#2514 items 1, 2, 3, 6, 7). Every file is invented.
import { describe, expect, it } from "vitest";
import { utf16 } from "../../bytes.test-helper.ts";
import { hidesDigitBreak, stripInvisible } from "./clean.ts";
import { collectEvidence, figuresDepend } from "./evidence.ts";
import { LANGUAGE_LETTERS } from "./languages.ts";
import { readText, type FileText } from "./read-text.ts";
import { codeTable, SINGLE_BYTE_ENCODINGS, type SingleByteEncoding } from "./tables.ts";

const utf8 = (text: string) => new TextEncoder().encode(text);
const bytes = (...parts: (string | number)[]) =>
  Uint8Array.from(parts.flatMap((part) => (typeof part === "number" ? [part] : [...utf8(part)])));

function read(file: Uint8Array, declared: string | null = null): FileText {
  const reading = readText(file, { declared });
  if (reading.kind !== "text") throw new Error(`refused: ${reading.reason}`);
  return reading;
}

/** The reverse of a code page; a character it lacks is left out. */
function encode(text: string, encoding: SingleByteEncoding): Uint8Array {
  const reverse = new Map(Array.from(codeTable(encoding), (code, b) => [code, b] as const));
  return Uint8Array.from(
    Array.from(text).flatMap((c) => {
      const b = reverse.get(c.codePointAt(0)!);
      return b === undefined ? [] : [b];
    }),
  );
}

const offersUtf8 = (file: Uint8Array, declared: string | null = null) => {
  const reading = read(file, declared);
  return reading.encoding === "utf-8" && reading.basis === "open" && reading.alternatives.length > 0;
};

describe("ENG-01@engine FR 3: UTF-8 damaged by a stray byte", () => {
  const row = (stray: number, names: number) =>
    bytes(
      "Date;Payee;Amount\n",
      ..."x"
        .repeat(names)
        .split("")
        .map(() => "01.03.2026;Çağdaş;-1.50\n"),
      "02.03.2026;Shop ",
      stray,
      ";-2.00\n",
    );

  it.each([
    [0x85, 1],
    [0xff, 1],
    [0x85, 40],
    [0xff, 40],
  ])("ENG-01@engine FR 3: byte %i beside %i names is an open field, UTF-8 first", (stray, names) => {
    const reading = read(row(stray, names));
    expect(reading).toMatchObject({ encoding: "utf-8", basis: "open", namesReadAs: null });
    expect(reading.text).toContain("Çağdaş");
    expect(reading.text).toContain("Shop \ufffd;");
    expect(reading.alternatives.length).toBeGreaterThan(0);
    expect(reading.replacementLines).toEqual([names + 2]);
  });

  it("ENG-01@engine FR 3: CJK names, a declared page and a file cut inside its last character", () => {
    expect(offersUtf8(bytes("01.03.2026;東京;-1\n", 0x85))).toBe(true);
    expect(offersUtf8(row(0x85, 3), "windows-1252")).toBe(true);
    expect(offersUtf8(utf8("01.03.2026;-1;Çağdaş").subarray(0, -1))).toBe(true);
    expect(offersUtf8(utf8("01.03.2026;-1;Café Señor 東").subarray(0, -1))).toBe(true);
  });

  const SHORT = ["Ні", "Рік", "Сі", "Мі;1", "Пі Єє", "СІЛЬПО", "ЇЖАК І Ко", "Café", "Ça va »", "Ã©t"];

  it("ENG-01@engine FR 3: no generated single-byte file gets the question", () => {
    const wrong: string[] = [];
    let state = 7;
    const next = (below: number) => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) % below;
    for (const encoding of SINGLE_BYTE_ENCODINGS) {
      // Names as they are written: a title or capitals, frequent letters (listed first) more often; in a Latin
      // script a diacritic stands among ASCII letters.
      const word = () => {
        const letters = Array.from(LANGUAGE_LETTERS[next(LANGUAGE_LETTERS.length)]!).filter(
          (c) => encode(c, encoding).length === 1,
        );
        const latin = !letters.some((c) => /[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(c));
        const letter = () =>
          latin && next(3) > 0
            ? "aeonrst"[next(7)]!
            : (letters[Math.min(next(letters.length || 1), next(letters.length || 1))] ?? "a");
        const drawn = Array.from({ length: 2 + next(7) }, letter).join("");
        const title = drawn[0]!.toUpperCase() + drawn.slice(1);
        return next(4) === 0 ? drawn.toUpperCase() : title;
      };
      const files = [...SHORT];
      for (let i = 0; i < 100; i++) files.push(Array.from({ length: 1 + next(4) }, word).join(" ") + ";-1\n");
      for (const file of files) {
        const encoded = encode(file, encoding);
        if (encoded.length > 0 && offersUtf8(encoded)) wrong.push(`${encoding} ${file}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 30_000);
});

describe("ENG-01@engine FR 6: more invisible characters", () => {
  const INVISIBLE = [0xad, 0x34f, 0x180e, 0x206a, 0x206f, 0xfe00, 0xfe0f, 0xe0000, 0xe0041, 0xe007f];

  it.each(INVISIBLE)("ENG-01@engine FR 6: U+%i is removed and still breaks two digits", (code) => {
    const mark = String.fromCodePoint(code);
    expect(stripInvisible(`-12${mark}`)).toBe("-12");
    expect(hidesDigitBreak(`1${mark}2`)).toBe(true);
    expect(hidesDigitBreak(`${mark}12${mark}`)).toBe(false);
  });
});

describe("ENG-01@engine: a DOS end-of-file byte", () => {
  it("ENG-01@engine FR 3: one trailing 0x1A is ignored, in every kind of text", () => {
    for (const file of [utf8("a;1\n\x1a"), utf16("a;1\n\x1a", "le", true), bytes("Caf", 0xe9, ";1\n\x1a")]) {
      const reading = read(file);
      expect(reading.basis).not.toBe("open");
      expect(reading.text.endsWith("\n")).toBe(true);
    }
  });

  it("ENG-01@engine FR 3: two of them, or one elsewhere, stay an open field", () => {
    for (const text of ["a;1\n\x1a\x1a", "a\x1a;1\n", "a;1\x1a\n"]) {
      expect(read(utf8(text))).toMatchObject({ text, basis: "open" });
    }
  });
});

describe("ENG-01@engine FR 1: a short file with one zero byte", () => {
  it.each(["a;1\0", "abcdefghij;1\0x\n", "\0a", "a\0"])(
    "ENG-01@engine FR 1: «%j» is no proven UTF-16",
    (text) => {
      const reading = read(utf8(text));
      expect(reading).toMatchObject({ encoding: "utf-8", basis: "open", text });
    },
  );

  it("ENG-01@engine FR 1: a short UTF-16 file without a mark still reads", () => {
    expect(read(utf16("a;1\n", "le", false))).toMatchObject({ encoding: "utf-16le", basis: "proof" });
  });
});

describe("ENG-01@engine edge case 4: lines with U+FFFD", () => {
  it("ENG-01@engine FR 3: 30 M line feeds and one mark are passed quickly", () => {
    const file = new Uint8Array(30 * 1024 * 1024).fill(10);
    file.set(utf8("\ufffd"), 0);
    const from = performance.now();
    expect(read(file).replacementLines).toEqual([1]);
    expect(performance.now() - from).toBeLessThan(4_000); // CI під coverage приблизно втричі повільніший за локальний прогін
  }, 30_000);
});

describe("ENG-01@engine FR 3: a long joined word beside a figure", () => {
  it("ENG-01@engine FR 3: a month at its end counts like one at its start", () => {
    const long = "Ü\u00a0".repeat(60);
    for (const text of [`1 März\u00a0${long};`, `1 ${long}März;`, `${long}März 1;`]) {
      const file = encode(text, "windows-1252");
      expect(figuresDepend(file, collectEvidence(file), "windows-1252", ["windows-1250"])).toBe(false);
      expect(figuresDepend(file, collectEvidence(file), "windows-1252", ["cp852"])).toBe(true);
    }
  });
});
