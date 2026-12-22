// One page from pixels to words (IMP-13@import FR 1, FR 2, FR 3): scale, even out the background, find which way up it
// is, settle the languages, denoise, level, erase table lines, raise the contrast, read.
import {
  busiestStrip,
  deskew,
  denoise,
  eraseLines,
  flattenBackground,
  IDENTITY,
  isVertical,
  linesRunAcross,
  OCR_LIMITS,
  onOriginal,
  packsForHint,
  packsForScript,
  PROBE_PACKS,
  readingScore,
  scaleToSide,
  skewOf,
  stretchContrast,
  turn,
  type EngineWord,
  type GrayImage,
  type OcrPack,
  type OcrWord,
  type Placed,
} from "../domain/index.ts";

/** The recognition engine: the words of a prepared page. */
export interface Engine {
  /** Refuses with `LANGUAGE_UNAVAILABLE` or `OCR_UNAVAILABLE` when a pack or the engine is not installed. */
  require(packs: readonly OcrPack[]): void;
  read(image: GrayImage, packs: readonly OcrPack[]): Promise<EngineWord[]>;
}

export interface OcrPage {
  /** The original's size in pixels; word boxes are in them. */
  readonly width: number;
  readonly height: number;
  /** Degrees clockwise the page was turned to stand upright, and the slope then levelled. */
  readonly turned: 0 | 90 | 180 | 270;
  readonly skew: number;
  readonly languages: readonly OcrPack[];
  readonly words: readonly OcrWord[];
}

/** Height of the probe strip on the working page. */
const PROBE_ROWS = 600;

const finish = (image: GrayImage): GrayImage => stretchContrast(eraseLines(image));

export async function recognizePage(
  original: GrayImage,
  engine: Engine,
  hint?: readonly string[],
): Promise<OcrPage> {
  const hinted = hint?.length ? packsForHint(hint) : null;
  const probePacks = hinted ?? PROBE_PACKS;
  engine.require(probePacks);

  const scaled = scaleToSide({ image: original, toOriginal: IDENTITY }, OCR_LIMITS.workingSide);
  const flat: Placed = { ...scaled, image: flattenBackground(scaled.image) };

  const across = linesRunAcross(eraseLines(flat.image));
  let best: { degrees: 0 | 90 | 180 | 270; words: EngineWord[]; score: number } | undefined;
  for (const degrees of across ? ([0, 180] as const) : ([90, 270] as const)) {
    const upright = turn(flat, degrees);
    const level = deskew(upright, skewOf(upright.image).degrees);
    const words = await engine.read(finish(busiestStrip(level.image, PROBE_ROWS)), probePacks);
    const score = readingScore(words);
    if (!best || score > best.score) best = { degrees, words, score };
  }
  const { degrees, words: probe } = best!;

  // FR 3: a hint skips the script; without one the probe strip's letters decide.
  const packs = hinted ?? packsForScript(probe.map((word) => word.text));
  engine.require(packs);

  const upright = turn(flat, degrees);
  const clean: Placed = { ...upright, image: denoise(upright.image) };
  const skew = skewOf(eraseLines(clean.image)).degrees;
  const level = deskew(clean, skew);
  const words = (await engine.read(finish(level.image), packs)).filter((word) => !isVertical(word));

  return {
    width: original.width,
    height: original.height,
    turned: degrees,
    skew,
    languages: packs,
    words: onOriginal(words, level.toOriginal),
  };
}
