// The real engine on synthetic pages drawn in code (no real document).
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { canvas, page, png, SQUARE, text, tiff } from "../../../../test/fixtures/ocr/draw.ts";
import { IDENTITY, pictureHeader, turn, type GrayImage } from "../domain/index.ts";
import { isolatedOcrReader } from "./isolation/ocr-run.ts";
import { tesseractEngine, wordsOfTsv } from "./tesseract/engine.ts";
import { loadModel, MODEL_SHA256 } from "./tesseract/models.ts";

const SLOW = 120_000;
const b64 = (value: string) => new Uint8Array(Buffer.from(value, "base64"));
const statement = () =>
  page(["01.03.2026  COFFEE  -12.50", "02.03.2026  BOOKSTORE  -1200,00", "04.03.2026  SALARY  +2500.00"]);
const turned = (image: GrayImage, degrees: 90 | 270) => turn({ image, toOriginal: IDENTITY }, degrees).image;

describe("IMP-13@import FR 1: recognition by our own engine", () => {
  it(
    "IMP-13@import AC2 (FR 1, FR 2), the module's part: a page turned by 90 degrees is turned back and its lines read",
    async () => {
      const result = await isolatedOcrReader().recognize({
        kind: "file",
        bytes: png(turned(statement(), 90)),
      });
      expect(result).toMatchObject({ turned: 270, languages: ["eng"], pages: 1, width: 900, height: 1600 });
      const read = [0, 1, 2].map((line) =>
        result.words
          .filter((w) => w.line === line)
          .map((w) => w.text)
          .join(" "),
      );
      expect(read).toEqual([
        "01.03.2026 COFFEE -12.50",
        "02.03.2026 BOOKSTORE -1200,00",
        "04.03.2026 SALARY +2500.00",
      ]);
      for (const { confidence, box } of result.words) {
        expect(confidence).toBeGreaterThan(0.3);
        // On the turned original the lines stand upright.
        expect(box.height).toBeGreaterThan(box.width);
        expect(box.x + box.width).toBeLessThanOrEqual(900);
        expect(box.y + box.height).toBeLessThanOrEqual(1600);
      }
    },
    SLOW,
  );

  it(
    "IMP-13@import FR 3: the script of a Cyrillic page is found by the engine",
    async () => {
      const result = await isolatedOcrReader().recognize({
        kind: "pixels",
        image: page(
          ["ОПЛАТА КАРТКОЮ  -100,00", "КАРТКА  АПТЕКА  -55,10", "ПЛАТА  КАСА  -12,30"].map((l) =>
            l.replace("Ю", "А"),
          ),
        ),
      });
      expect(result.languages).toEqual(["ukr", "eng"]);
      expect(result.words.map((w) => w.text)).toContain("АПТЕКА");
    },
    SLOW,
  );

  it("IMP-13@import FR 1: decodes PNG, JPEG, WebP and each picture of a TIFF inside the engine", async () => {
    const engine = await tesseractEngine();
    const decode = (bytes: Uint8Array, at = 1) => engine.decode(pictureHeader(bytes, at));
    const first = canvas(48, 24);
    text(first, "1", 4, 4, 2);
    expect(decode(png(first)).data).toEqual(first.data);
    for (const sample of [SQUARE.jpeg, SQUARE.webp]) {
      const image = decode(b64(sample));
      expect([image.width, image.height]).toEqual([48, 24]);
      expect(image.data[12 * 48 + 12]).toBeLessThan(40);
      expect(image.data[12 * 48 + 40]).toBeGreaterThan(215);
    }
    const two = tiff([first, canvas(10, 20, 7)]);
    expect(decode(two).data).toEqual(first.data);
    expect(decode(two, 2)).toMatchObject({ width: 10, height: 20 });
    expect(decode(two, 2).data[0]).toBe(7);
  });

  it("IMP-13@import FR 1: a cut or lying file is damage, never a partial picture", async () => {
    const engine = await tesseractEngine();
    const image = canvas(300, 200);
    text(image, "123456", 10, 10);
    const whole = png(image);
    const bad = [
      whole.subarray(0, whole.length - 30),
      png(image, { height: 4000 }),
      b64(SQUARE.jpeg).subarray(0, b64(SQUARE.jpeg).length - 30),
      b64(SQUARE.webp).subarray(0, 40),
    ];
    for (const bytes of bad) expect(() => engine.decode(pictureHeader(bytes))).toThrow("CORRUPTED");
  });

  it(
    "IMP-13@import FR 1: the engine reaches no network",
    async () => {
      const fetch = vi.spyOn(globalThis, "fetch");
      const engine = await tesseractEngine();
      await engine.read(statement(), ["eng"]);
      expect(fetch).not.toHaveBeenCalled();
      fetch.mockRestore();
    },
    SLOW,
  );
});

describe("IMP-13@import FR 13: no tools or no language on the server", () => {
  it("IMP-13@import FR 13: an engine that does not load is «temporarily unavailable»", async () => {
    await expect(tesseractEngine({ core: () => Promise.reject(new Error("no wasm")) })).rejects.toThrow(
      "OCR_UNAVAILABLE",
    );
  });

  it("IMP-13@import FR 13: an asked language without its pack is «not available»; no English — no tools", async () => {
    const engine = await tesseractEngine({ modelPath: () => "/nowhere" });
    expect(() => engine.require(["pol"])).toThrow("LANGUAGE_UNAVAILABLE");
    expect(() => engine.require(["eng"])).toThrow("OCR_UNAVAILABLE");
  });

  it("IMP-13@import FR 3: the seven release packs load, each the pinned file", async () => {
    const packs = Object.keys(MODEL_SHA256) as (keyof typeof MODEL_SHA256)[];
    expect(packs).toHaveLength(7);
    for (const pack of packs) expect(loadModel(pack).byteLength).toBeGreaterThan(100_000);
  });

  it("IMP-13@import FR 13: a model that is not the pinned one is not used", () => {
    const folder = mkdtempSync(join(tmpdir(), "ocr-"));
    const file = join(folder, "eng.traineddata.gz");
    writeFileSync(file, "another file");
    expect(() => loadModel("eng", () => file)).toThrow("OCR_UNAVAILABLE");
    rmSync(folder, { recursive: true });
  });

  it("IMP-13@import FR 13: an unlisted language is refused before a thread starts", async () => {
    await expect(
      isolatedOcrReader().recognize({ kind: "pixels", image: canvas(10, 10) }, { languages: ["ja"] }),
    ).rejects.toThrow("LANGUAGE_UNAVAILABLE");
  });
});

describe("IMP-13@import FR 1: the isolated worker", () => {
  const source = { kind: "pixels", image: canvas(100, 100) } as const;
  const misbehaving = (code: string) => new URL(`data:text/javascript,${encodeURIComponent(code)}`);

  it("IMP-13@import FR 2: what the header refuses never reaches a thread", async () => {
    const reader = isolatedOcrReader({ workerUrl: misbehaving("throw new Error('started')") });
    await expect(
      reader.recognize({ kind: "file", bytes: png(canvas(2, 2), { width: 50_000 }) }),
    ).rejects.toThrow("IMAGE_TOO_LARGE");
    await expect(
      reader.recognize({ kind: "pixels", image: { width: 20_000, height: 1, data: new Uint8Array(1) } }),
    ).rejects.toThrow("IMAGE_TOO_LARGE");
    await expect(
      reader.recognize({ kind: "pixels", image: { width: 10, height: 10, data: new Uint8Array(1) } }),
    ).rejects.toThrow("CORRUPTED");
  });

  it(
    "IMP-13@import FR 1: a worker that hangs, crashes or answers nonsense gives a code",
    async () => {
      const run = (code: string, timeoutMs = 20_000) =>
        isolatedOcrReader({ workerUrl: misbehaving(code), timeoutMs }).recognize(source);
      await expect(run("setInterval(() => {}, 1000)", 300)).rejects.toThrow("TIMEOUT");
      await expect(run("throw new Error('x')")).rejects.toThrow("CORRUPTED");
      await expect(
        run("import('node:worker_threads').then((w) => w.parentPort.postMessage({ refused: 'x' }))"),
      ).rejects.toThrow("CORRUPTED");
      await expect(
        isolatedOcrReader({ totalMemoryMb: 64 }).recognize({ kind: "pixels", image: canvas(3000, 3000) }),
      ).rejects.toThrow("MEMORY");
    },
    SLOW,
  );

  it("IMP-13@import FR 1: the TSV of the engine becomes words with lines", () => {
    const row = (line: number, word: number, conf: number, value: string) =>
      ["5", "1", "1", "1", line, word, 1, 2, 3, 4, conf, value].join("\t");
    expect(
      wordsOfTsv([row(1, 1, 91, "A"), row(1, 2, -1, "B"), row(2, 1, 50, "C"), row(2, 2, 50, " ")].join("\n")),
    ).toMatchObject([
      { text: "A", confidence: 0.91, line: 0, box: { x: 1, y: 2, width: 3, height: 4 } },
      { text: "B", confidence: 0, line: 0 },
      { text: "C", confidence: 0.5, line: 1 },
    ]);
  });
});
