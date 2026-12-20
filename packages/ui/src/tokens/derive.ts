/**
 * Dark values of new v2 tokens (release ds, row C1; owner decision Q-099 «а»: the lead derives them in code with a
 * contrast check). Colours are lifted in OKLCH lightness — hue kept, chroma lowered only to stay inside sRGB — until
 * they reach the contrast they need; a tone is the colour laid thinly over a surface. Pure functions of `#RRGGBB`.
 */
import { contrastRatio } from "./contrast.ts";

type Rgb = readonly [number, number, number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const channels = (hex: string): Rgb =>
  [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as Rgb;
const byte = (c: number) =>
  Math.round(Math.min(1, Math.max(0, c)) * 255)
    .toString(16)
    .padStart(2, "0")
    .toUpperCase();

/** `#RRGGBB` → OKLab `[L, a, b]` (Björn Ottosson's matrices). */
export function toOklab(hex: string): Rgb {
  const [r, g, b] = channels(hex).map(toLinear) as unknown as Rgb;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** OKLab → linear sRGB (may fall outside 0…1). */
function linearRgb([L, a, b]: Rgb): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

const inGamut = (rgb: Rgb) => rgb.every((c) => c >= -1e-6 && c <= 1 + 1e-6);

/** OKLab → `#RRGGBB`; outside sRGB the chroma is lowered (hue and lightness kept) until the colour fits. */
export function fromOklab([L, a, b]: Rgb): string {
  let k = 1;
  if (!inGamut(linearRgb([L, a, b]))) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(linearRgb([L, a * mid, b * mid]))) lo = mid;
      else hi = mid;
    }
    k = lo;
  }
  return `#${linearRgb([L, a * k, b * k])
    .map((c) => byte(toGamma(c)))
    .join("")}`;
}

/** `share` of `colour` over `ground`, mixed in sRGB like CSS `color-mix(in srgb, …)`. */
export function tone(colour: string, ground: string, share: number): string {
  const g = channels(ground);
  return `#${channels(colour)
    .map((c, i) => byte(c * share + g[i]! * (1 - share)))
    .join("")}`;
}

/** Step of OKLCH lightness per try. */
export const LIGHTNESS_STEP = 0.005;
/** Share of a dark asset colour in its dark tone. */
export const DARK_TONE_SHARE = 0.16;

/**
 * The dark colour and tone of a graphic token from its light colour: the first colour (lightness raised
 * from the light value in `LIGHTNESS_STEP`s) that has at least `minimum` : 1 both with `surface` and with its own tone
 * (`DARK_TONE_SHARE` of it over `surface`).
 */
export function deriveDark(
  light: string,
  surface: string,
  minimum: number,
): { colour: string; tone: string } {
  const [L0, a, b] = toOklab(light);
  for (let L = L0; L <= 1; L += LIGHTNESS_STEP) {
    const colour = fromOklab([L, a, b]);
    const t = tone(colour, surface, DARK_TONE_SHARE);
    if (contrastRatio(colour, surface) >= minimum && contrastRatio(colour, t) >= minimum)
      return { colour, tone: t };
  }
  throw new Error(`No dark value of ${light} reaches ${minimum} : 1 on ${surface}`);
}
