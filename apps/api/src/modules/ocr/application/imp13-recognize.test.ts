import { describe, expect, it } from "vitest";
import { canvas, page, stroke, text } from "../../../../test/fixtures/ocr/draw.ts";
import { OcrError, skewOf, type EngineWord, type GrayImage, type OcrPack } from "../domain/index.ts";
import { recognizePage, type Engine } from "./recognize.ts";

const word = (value: string, over: Partial<EngineWord> = {}): EngineWord => ({
  text: value,
  confidence: 0.9,
  line: 0,
  box: { x: 10, y: 10, width: 60, height: 20 },
  ...over,
});

/** An engine that notes what it was asked and answers with the given words. */
function engine(words: readonly EngineWord[], missing: readonly OcrPack[] = []) {
  const read: { packs: readonly OcrPack[]; image: GrayImage }[] = [];
  const fake: Engine = {
    require(packs) {
      if (packs.some((pack) => missing.includes(pack))) throw new OcrError("LANGUAGE_UNAVAILABLE");
    },
    async read(image, packs) {
      read.push({ image, packs });
      return [...words];
    },
  };
  return { fake, read };
}

const lines = () => page(["0123456789 0123", "456 7890 123456", "789 0123 456789"], 900, 500, 6);

// Preparing a page is seconds of arithmetic over millions of pixels.
describe("IMP-13@import: one page through the pipeline", { timeout: 120_000 }, () => {
  it("IMP-13@import AC11 (FR 3): a hint «uk» skips finding the script and reads with Ukrainian and English", async () => {
    // The page's words are Latin: had the script been looked for, English alone would have been chosen.
    const { fake, read } = engine([word("COFFEE")]);
    const result = await recognizePage(lines(), fake, ["uk"]);
    expect(result.languages).toEqual(["ukr", "eng"]);
    for (const call of read) expect(call.packs).toEqual(["ukr", "eng"]);
  });

  it("IMP-13@import FR 3: without a hint a probe strip is read and its script picks the packs", async () => {
    for (const [seen, packs] of [
      ["Оплата", ["ukr", "eng"]],
      ["COFFEE", ["eng"]],
    ] as const) {
      const { fake, read } = engine([word(seen)]);
      expect((await recognizePage(lines(), fake)).languages).toEqual(packs);
      expect(read).toHaveLength(3);
      expect(read[0]!.image.height).toBeLessThan(read[2]!.image.height);
      expect(read[2]!.packs).toEqual(packs);
    }
  });

  it("IMP-13@import FR 13: a missing language stops the page before it is prepared", async () => {
    const { fake, read } = engine([], ["pol"]);
    await expect(recognizePage(lines(), fake, ["pl"])).rejects.toThrow("LANGUAGE_UNAVAILABLE");
    expect(read).toHaveLength(0);
  });

  it("IMP-13@import EC2: words standing upright are left out", async () => {
    const upright = word("BANK", { box: { x: 0, y: 0, width: 20, height: 90 } });
    const { fake } = engine([word("COFFEE"), upright]);
    expect((await recognizePage(lines(), fake, ["en"])).words.map((w) => w.text)).toEqual(["COFFEE"]);
  });

  it("IMP-13@import EC1: a perspective distortion is not corrected — only the one common slope is", async () => {
    // Lines of text that run together towards the right: 3° down at the top, 3° up at the bottom.
    const distorted = canvas(900, 600);
    for (const [y, rise] of [
      [150, 26],
      [190, 26],
      [420, -26],
      [460, -26],
    ] as const)
      for (let x = 100; x < 600; x += 50)
        stroke(distorted, x, y + ((x - 100) * rise) / 500, x + 25, y + ((x - 75) * rise) / 500, 10);
    const { fake, read } = engine([word("X")]);
    const result = await recognizePage(distorted, fake, ["en"]);
    const prepared = read.at(-1)!.image;
    const half = (from: number): GrayImage => ({
      width: prepared.width,
      height: prepared.height / 2,
      data: prepared.data.subarray(from * prepared.width, (from + prepared.height / 2) * prepared.width),
    });
    const spread = skewOf(half(0)).degrees - skewOf(half(prepared.height / 2)).degrees;
    expect(Math.abs(result.skew)).toBeLessThanOrEqual(8);
    expect(spread).toBeGreaterThan(4);
  });

  it("IMP-13@import FR 1: gives the original's size and boxes on it", async () => {
    const image = canvas(660, 330);
    text(image, "123 456", 100, 100);
    const { fake } = engine([word("123", { box: { x: 500, y: 500, width: 100, height: 50 } })]);
    const result = await recognizePage(image, fake, ["en"]);
    expect([result.width, result.height, result.turned]).toEqual([660, 330, 0]);
    expect(result.words[0]!.box).toEqual({ x: 100, y: 100, width: 20, height: 10 });
  });
});
