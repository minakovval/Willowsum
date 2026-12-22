import { describe, expect, it } from "vitest";
import { canvas, page, stroke, type Canvas } from "../../../../test/fixtures/ocr/draw.ts";
import {
  apply,
  denoise,
  deskew,
  eraseLines,
  flattenBackground,
  IDENTITY,
  linesRunAcross,
  scaleToSide,
  skewOf,
  speckShare,
  stretchContrast,
  turn,
  turnByExif,
  type GrayImage,
} from "./image.ts";
import { OcrError } from "./limits.ts";
import { packsForHint, packsForScript } from "./language.ts";
import { isVertical, onOriginal } from "./words.ts";

const at = (image: GrayImage, x: number, y: number) => image.data[y * image.width + x]!;
/** Rows of dashes standing for lines of text, sloped by `degrees`. */
function rows(degrees: number): Canvas {
  const out = canvas(800, 600);
  const slope = Math.tan((degrees * Math.PI) / 180);
  for (let row = 0; row < 8; row++)
    for (let x = 100; x < 660; x += 40) {
      const y = 120 + row * 50 + (x - 400) * slope;
      stroke(out, x, y, x + 22, y + 22 * slope, 10);
    }
  return out;
}

describe("IMP-13@import FR 2: preparing a page", () => {
  it("IMP-13@import FR 2: scales the longer side to 3300 px, up or down, and keeps the way back", () => {
    for (const size of [400, 9000]) {
      const scaled = scaleToSide({ image: canvas(size, size / 2), toOriginal: IDENTITY }, 3300);
      expect([scaled.image.width, scaled.image.height]).toEqual([3300, 1650]);
      const [x, y] = apply(scaled.toOriginal, 3300, 1650);
      expect([Math.round(x), Math.round(y)]).toEqual([size, size / 2]);
    }
  });

  it("IMP-13@import FR 2: evens out a shadow across the page", () => {
    const shaded = canvas(600, 300);
    for (let y = 0; y < 300; y++)
      for (let x = 0; x < 600; x++) shaded.data[y * 600 + x] = 230 - Math.round((x / 600) * 150);
    stroke(shaded, 500, 150, 560, 150, 8, 10);
    const flat = flattenBackground(shaded);
    expect(at(flat, 20, 50)).toBeGreaterThan(240);
    expect(at(flat, 580, 50)).toBeGreaterThan(240);
    expect(at(flat, 530, 150)).toBeLessThan(80);
  });

  it("IMP-13@import FR 2: turns by 90, 180 and 270 degrees, each box leading back to its place", () => {
    const image = canvas(40, 20);
    image.data[2 * 40 + 3] = 0;
    for (const degrees of [90, 180, 270] as const) {
      const turned = turn({ image, toOriginal: IDENTITY }, degrees);
      const found = turned.image.data.indexOf(0);
      const [x, y] = [found % turned.image.width, Math.floor(found / turned.image.width)];
      expect(apply(turned.toOriginal, x + 0.5, y + 0.5)).toEqual([3.5, 2.5]);
    }
    expect(linesRunAcross(rows(0))).toBe(true);
    expect(linesRunAcross(turn({ image: rows(0), toOriginal: IDENTITY }, 90).image)).toBe(false);
  });

  it("IMP-13@import FR 2: a photo stands as its EXIF orientation says", () => {
    const image = canvas(4, 2);
    image.data[0] = 0;
    const corner = (orientation: number) => {
      const out = turnByExif(image, orientation);
      const found = out.data.indexOf(0);
      return [out.width, found % out.width, Math.floor(found / out.width)];
    };
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(corner)).toEqual([
      [4, 0, 0],
      [4, 3, 0],
      [4, 3, 1],
      [4, 0, 1],
      [2, 0, 0],
      [2, 1, 0],
      [2, 1, 3],
      [2, 0, 3],
    ]);
  });

  it("IMP-13@import FR 2: removes noise only from a noisy page", () => {
    const clean = page(["0123456789"], 800, 300);
    expect(denoise(clean)).toBe(clean);
    const noisy = canvas(200, 200);
    for (let i = 0; i < 400; i++) noisy.data[((i * 97) % 198) * 200 + 200 + ((i * 31) % 198) + 1] = 0;
    expect(speckShare(noisy)).toBeGreaterThan(0.004);
    expect(speckShare(denoise(noisy))).toBeLessThan(0.001);
  });

  it("IMP-13@import FR 2: finds and levels a slope of up to 8 degrees", () => {
    for (const degrees of [-7, -2, 3, 8]) {
      const found = skewOf(rows(degrees)).degrees;
      expect(found).toBeCloseTo(degrees, 0);
      const level = deskew({ image: rows(degrees), toOriginal: IDENTITY }, found);
      expect(Math.abs(skewOf(level.image).degrees)).toBeLessThanOrEqual(0.5);
    }
    expect(Math.abs(skewOf(rows(14)).degrees)).toBeLessThanOrEqual(8);
  });

  it("IMP-13@import FR 2: erases table lines and keeps the text", () => {
    const table = page(["1234"], 800, 400);
    stroke(table, 20, 300, 780, 300, 3);
    stroke(table, 700, 20, 700, 380, 3);
    stroke(table, 40, 350, 760, 350, 30);
    const clean = eraseLines(table);
    expect(at(clean, 400, 300)).toBe(255);
    expect(at(clean, 700, 200)).toBe(255);
    expect(at(clean, 400, 350)).toBe(0);
    const before = page(["1234"], 800, 400);
    expect(clean.data.subarray(0, 800 * 200)).not.toEqual(canvas(800, 200).data);
    expect(at(clean, 96, 124)).toBe(at(before, 96, 124));
  });

  it("IMP-13@import FR 2: raises the contrast of a faded page and leaves a blank one", () => {
    const faded = canvas(100, 100, 200);
    stroke(faded, 10, 50, 90, 50, 10, 120);
    const sharp = stretchContrast(faded);
    expect([at(sharp, 50, 50), at(sharp, 5, 5)]).toEqual([0, 255]);
    const blankPage = canvas(10, 10, 250);
    expect(stretchContrast(blankPage).data).toBe(blankPage.data);
  });
});

describe("IMP-13@import FR 3: the language packs", () => {
  it("IMP-13@import FR 3: at most three packs of the seven languages, English always last", () => {
    expect(packsForHint(["uk"])).toEqual(["ukr", "eng"]);
    expect(packsForHint(["en", "de", "uk", "pl"])).toEqual(["deu", "ukr", "eng"]);
    expect(packsForHint(["es", "fr"])).toEqual(["spa", "fra", "eng"]);
    expect(packsForHint(["ca"])).toEqual(["cat", "eng"]);
    expect(packsForHint(["en"])).toEqual(["eng"]);
  });

  it("IMP-13@import FR 3: without a hint the script decides", () => {
    expect(packsForScript(["Оплата", "карткою", "COFFEE"])).toEqual(["ukr", "eng"]);
    expect(packsForScript(["Coffee", "shop", "12.50", "Київ"])).toEqual(["eng"]);
    expect(packsForScript(["12.50"])).toEqual(["eng"]);
  });

  it("IMP-13@import FR 13: a language outside the release is «not available»", () => {
    for (const code of ["ja", "toString", "ukr"])
      expect(() => packsForHint([code])).toThrow(new OcrError("LANGUAGE_UNAVAILABLE"));
  });
});

describe("IMP-13@import EC2: vertical text", () => {
  const word = (text: string, width: number, height: number) => ({
    text,
    confidence: 0.9,
    line: 0,
    box: { x: 0, y: 0, width, height },
  });

  it("IMP-13@import EC2: an upright box of several characters is not text to read", () => {
    expect(isVertical(word("BANK", 20, 90))).toBe(true);
    expect(isVertical(word("BANK", 90, 20))).toBe(false);
    expect(isVertical(word("1", 6, 30))).toBe(false);
  });

  it("IMP-13@import FR 1: a word's box is given on the original picture", () => {
    const [placed] = onOriginal([word("A", 10, 4)], [0, 2, -2, 0, 100, 0]);
    expect(placed!.box).toEqual({ x: 92, y: 0, width: 8, height: 20 });
  });
});
