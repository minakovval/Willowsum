// The words of a recognised page (IMP-13@import FR 1, FR 2): placed back on the original picture.
import { apply, type Affine } from "./image.ts";

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A word as the engine read it on the prepared page. */
export interface EngineWord {
  readonly text: string;
  /** 0…1. */
  readonly confidence: number;
  /** Words of one text line share a number, from the top. */
  readonly line: number;
  readonly box: Box;
}

/** The same word with its box on the original picture. The text is the file's: never log or audit it. */
export type OcrWord = EngineWord;

/** How sure the engine is of the whole: the sum of confidences by characters. Picks which way up a page is. */
export function readingScore(words: readonly EngineWord[]): number {
  return words.reduce((sum, word) => sum + Math.max(0, word.confidence - 0.3) * [...word.text].length, 0);
}

/** EC2: a box that stands upright although it holds several characters is vertical text, which is not read. */
export function isVertical({ text, box }: EngineWord): boolean {
  return [...text].length >= 2 && box.height > box.width * 1.8;
}

const round = (value: number): number => Math.round(value * 10) / 10;

export function onOriginal(words: readonly EngineWord[], toOriginal: Affine): OcrWord[] {
  return words.map((word) => {
    const { x, y, width, height } = word.box;
    const corners = [
      apply(toOriginal, x, y),
      apply(toOriginal, x + width, y),
      apply(toOriginal, x, y + height),
      apply(toOriginal, x + width, y + height),
    ];
    const xs = corners.map(([cx]) => cx);
    const ys = corners.map(([, cy]) => cy);
    return {
      ...word,
      box: {
        x: round(Math.min(...xs)),
        y: round(Math.min(...ys)),
        width: round(Math.max(...xs) - Math.min(...xs)),
        height: round(Math.max(...ys) - Math.min(...ys)),
      },
    };
  });
}
