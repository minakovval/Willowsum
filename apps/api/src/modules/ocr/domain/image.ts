// Preparing a page for recognition (IMP-13@import FR 2): pure functions over 8-bit grey pixels (0 black, 255 white).

export interface GrayImage {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}

/**
 * Where a point of a prepared page lies on the original: x' = a·x + c·y + e, y' = b·x + d·y + f. Scale, turns and
 * deskew only — there is no perspective correction (EC1).
 */
export type Affine = readonly [a: number, b: number, c: number, d: number, e: number, f: number];

export interface Placed {
  readonly image: GrayImage;
  readonly toOriginal: Affine;
}

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

export function apply([a, b, c, d, e, f]: Affine, x: number, y: number): [number, number] {
  return [a * x + c * y + e, b * x + d * y + f];
}

/** `outer` after `inner`. */
function compose(outer: Affine, inner: Affine): Affine {
  const [a, b, c, d, e, f] = inner;
  const [x, y] = apply(outer, e, f);
  return [
    outer[0] * a + outer[2] * b,
    outer[1] * a + outer[3] * b,
    outer[0] * c + outer[2] * d,
    outer[1] * c + outer[3] * d,
    x,
    y,
  ];
}

const blank = (width: number, height: number): GrayImage => ({
  width,
  height,
  data: new Uint8Array(width * height).fill(255),
});

/** A new image whose pixel (x, y) is sampled from `source` at `back(x, y)`, bilinear; outside the source is white. */
function sample(source: GrayImage, width: number, height: number, back: Affine): GrayImage {
  const out = blank(width, height);
  const { data } = source;
  const [w, h] = [source.width, source.height];
  const [a, b, c, d, e, f] = back;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // Pixel centres.
      const sx = a * (x + 0.5) + c * (y + 0.5) + e - 0.5;
      const sy = b * (x + 0.5) + d * (y + 0.5) + f - 0.5;
      if (sx <= -1 || sy <= -1 || sx >= w || sy >= h) continue;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      const tx = sx - x0;
      const ty = sy - y0;
      const at = (px: number, py: number) =>
        px < 0 || py < 0 || px >= w || py >= h ? 255 : data[py * w + px]!;
      out.data[y * width + x] = Math.round(
        (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) +
          (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty,
      );
    }
  }
  return out;
}

/** Scales the page so that its longer side is `side` pixels, up or down. */
export function scaleToSide({ image, toOriginal }: Placed, side: number): Placed {
  const factor = side / Math.max(image.width, image.height);
  if (factor === 1) return { image, toOriginal };
  let source = image;
  let step: Affine = IDENTITY;
  // Halving by averaging first: a bilinear sample alone would drop thin strokes of a much larger picture.
  let left = factor;
  while (left <= 0.5) {
    source = halve(source);
    step = compose(step, [2, 0, 0, 2, 0, 0]);
    left *= 2;
  }
  const width = Math.max(1, Math.round(image.width * factor));
  const height = Math.max(1, Math.round(image.height * factor));
  const back: Affine = [source.width / width, 0, 0, source.height / height, 0, 0];
  return { image: sample(source, width, height, back), toOriginal: compose(toOriginal, compose(step, back)) };
}

function halve(image: GrayImage): GrayImage {
  const width = Math.max(1, image.width >> 1);
  const height = Math.max(1, image.height >> 1);
  const out = blank(width, height);
  const at = (x: number, y: number) =>
    image.data[Math.min(y, image.height - 1) * image.width + Math.min(x, image.width - 1)]!;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      out.data[y * width + x] =
        (at(2 * x, 2 * y) + at(2 * x + 1, 2 * y) + at(2 * x, 2 * y + 1) + at(2 * x + 1, 2 * y + 1) + 2) >> 2;
  return out;
}

const BLOCK = 48;

/** Evens out shadows: every pixel is divided by the paper's brightness around it. */
export function flattenBackground(image: GrayImage): GrayImage {
  const { width, height, data } = image;
  const columns = Math.ceil(width / BLOCK);
  const rows = Math.ceil(height / BLOCK);
  const paper = new Float64Array(columns * rows);
  const counts = new Uint32Array(256);
  for (let row = 0; row < rows; row++)
    for (let column = 0; column < columns; column++) {
      counts.fill(0);
      let total = 0;
      for (let y = row * BLOCK; y < Math.min(height, (row + 1) * BLOCK); y++)
        for (let x = column * BLOCK; x < Math.min(width, (column + 1) * BLOCK); x++) {
          counts[data[y * width + x]!]!++;
          total++;
        }
      // The 90th percentile: the paper, not the ink and not a glare spot.
      let level = 255;
      for (let above = 0; level > 0; level--) {
        above += counts[level]!;
        if (above > total / 10) break;
      }
      paper[row * columns + column] = level;
    }
  // A block that is nearly all ink (a logo, a dark band) takes the paper of its neighbours.
  const smooth = paper.map((level, i) => {
    let best = level;
    const [column, row] = [i % columns, Math.floor(i / columns)];
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++) {
        const [x, y] = [column + dx, row + dy];
        if (x >= 0 && y >= 0 && x < columns && y < rows)
          best = Math.max(best, paper[y * columns + x]! * 0.75);
      }
    return best;
  });
  const out = blank(width, height);
  for (let y = 0; y < height; y++) {
    const fy = Math.min(rows - 1, Math.max(0, y / BLOCK - 0.5));
    const y0 = Math.floor(fy);
    const y1 = Math.min(rows - 1, y0 + 1);
    for (let x = 0; x < width; x++) {
      const fx = Math.min(columns - 1, Math.max(0, x / BLOCK - 0.5));
      const x0 = Math.floor(fx);
      const x1 = Math.min(columns - 1, x0 + 1);
      const top = smooth[y0 * columns + x0]! * (1 - fx + x0) + smooth[y0 * columns + x1]! * (fx - x0);
      const bottom = smooth[y1 * columns + x0]! * (1 - fx + x0) + smooth[y1 * columns + x1]! * (fx - x0);
      const level = Math.max(32, top * (1 - fy + y0) + bottom * (fy - y0));
      out.data[y * width + x] = Math.min(255, Math.round((data[y * width + x]! * 255) / level));
    }
  }
  return out;
}

/** Turns the page clockwise by a multiple of 90°. */
export function turn({ image, toOriginal }: Placed, degrees: 0 | 90 | 180 | 270): Placed {
  if (degrees === 0) return { image, toOriginal };
  const { width: w, height: h, data } = image;
  const [width, height] = degrees === 180 ? [w, h] : [h, w];
  const back: Affine =
    degrees === 90 ? [0, -1, 1, 0, 0, h] : degrees === 180 ? [-1, 0, 0, -1, w, h] : [0, 1, -1, 0, w, 0];
  const out = blank(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [sx, sy] = apply(back, x + 0.5, y + 0.5);
      out.data[y * width + x] = data[Math.floor(sy) * w + Math.floor(sx)]!;
    }
  return { image: out, toOriginal: compose(toOriginal, back) };
}

const NOISY_SHARE = 0.004;

/** The share of pixels that differ sharply from all four neighbours: specks of a bad scan, not strokes of text. */
export function speckShare({ width, height, data }: GrayImage): number {
  let specks = 0;
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const here = data[i]!;
      const sides = [data[i - 1]!, data[i + 1]!, data[i - width]!, data[i + width]!];
      if (sides.every((side) => side - here > 64) || sides.every((side) => here - side > 64)) specks++;
    }
  return specks / Math.max(1, (width - 2) * (height - 2));
}

/** A 3×3 median, only for a noisy page: it would thin the strokes of a clean one. */
export function denoise(image: GrayImage): GrayImage {
  if (speckShare(image) <= NOISY_SHARE) return image;
  const { width, height, data } = image;
  const out = { width, height, data: new Uint8Array(data) };
  const window = new Uint8Array(9);
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) window[n++] = data[(y + dy) * width + x + dx]!;
      window.sort();
      out.data[y * width + x] = window[4]!;
    }
  return out;
}

const INK = 160;

/** Clears long thin horizontal and vertical lines (table borders, underlines); thick dark areas stay. */
export function eraseLines(image: GrayImage): GrayImage {
  const { width, height, data } = image;
  const side = Math.max(width, height);
  const minimum = Math.max(40, Math.round(side / 22));
  const thickness = Math.max(3, Math.round(side / 400));
  const out = { width, height, data: new Uint8Array(data) };
  const scan = (lines: number, length: number, index: (line: number, at: number) => number, step: number) => {
    for (let line = 0; line < lines; line++) {
      let from = 0;
      for (let at = 0; at <= length; at++) {
        if (at < length && data[index(line, at)]! < INK) continue;
        if (at - from >= minimum)
          for (let i = from; i < at; i++) {
            // How thick the dark is across the line at this point.
            const here = index(line, i);
            let thick = 1;
            for (let k = 1; k <= thickness && line - k >= 0 && data[here - k * step]! < INK; k++) thick++;
            for (let k = 1; k <= thickness && line + k < lines && data[here + k * step]! < INK; k++) thick++;
            if (thick > thickness) continue;
            for (let k = -1; k <= 1; k++)
              if (line + k >= 0 && line + k < lines && (k === 0 || data[here + k * step]! < 230))
                out.data[here + k * step] = 255;
          }
        from = at + 1;
      }
    }
  };
  scan(height, width, (y, x) => y * width + x, width);
  scan(width, height, (x, y) => y * width + x, 1);
  return out;
}

/** Stretches the page's own darkest and lightest levels to black and white. */
export function stretchContrast({ width, height, data }: GrayImage): GrayImage {
  const counts = new Uint32Array(256);
  for (const value of data) counts[value]!++;
  const level = (share: number) => {
    let seen = 0;
    for (let v = 0; v < 256; v++) {
      seen += counts[v]!;
      if (seen > data.length * share) return v;
    }
    return 255;
  };
  const low = level(0.01);
  const high = level(0.6);
  if (high - low < 32) return { width, height, data };
  return {
    width,
    height,
    data: data.map((v) => Math.max(0, Math.min(255, Math.round(((v - low) * 255) / (high - low))))),
  };
}

/** The dark pixels of a page, thinned to at most `most`, for the projection profiles. */
function ink({ width, height, data }: GrayImage, most = 40_000): [number, number][] {
  let total = 0;
  for (const value of data) if (value < INK) total++;
  const every = Math.max(1, Math.ceil(total / most));
  const points: [number, number][] = [];
  let seen = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (data[y * width + x]! < INK && seen++ % every === 0) points.push([x - width / 2, y - height / 2]);
  return points;
}

/** How sharply the ink falls into rows when read along lines sloped by `degrees`. */
function sharpness(points: readonly [number, number][], degrees: number): number {
  const radians = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.sin(radians), Math.cos(radians)];
  const rows = new Map<number, number>();
  for (const [x, y] of points) {
    const row = Math.round((y * cos - x * sin) / 3);
    rows.set(row, (rows.get(row) ?? 0) + 1);
  }
  let sum = 0;
  for (const count of rows.values()) sum += count * count;
  return sum;
}

export const MAX_SKEW = 8;

/** The slope of the text lines in degrees (clockwise positive), within ±8°, and how sharp the rows are at it. */
export function skewOf(image: GrayImage): { degrees: number; sharpness: number } {
  const points = ink(image);
  let best = { degrees: 0, sharpness: sharpness(points, 0) };
  const tryAt = (degrees: number) => {
    if (Math.abs(degrees) > MAX_SKEW) return;
    const found = sharpness(points, degrees);
    if (found > best.sharpness) best = { degrees, sharpness: found };
  };
  for (let d = -MAX_SKEW; d <= MAX_SKEW; d += 0.5) tryAt(d);
  const coarse = best.degrees;
  for (let d = -4; d <= 4; d++) tryAt(coarse + d / 10);
  return best;
}

/** Whether the text lines run across the page (turns 0 or 180) or up and down it (90 or 270). */
export function linesRunAcross(image: GrayImage): boolean {
  const across = skewOf(image).sharpness;
  const down = skewOf(turn({ image, toOriginal: IDENTITY }, 90).image).sharpness;
  return across >= down;
}

/** Rotates the page about its centre so that lines sloped by `degrees` become level. */
export function deskew({ image, toOriginal }: Placed, degrees: number): Placed {
  if (Math.abs(degrees) < 0.2) return { image, toOriginal };
  const radians = (degrees * Math.PI) / 180;
  const [sin, cos] = [Math.sin(radians), Math.cos(radians)];
  const [cx, cy] = [image.width / 2, image.height / 2];
  const back: Affine = [cos, sin, -sin, cos, cx - cos * cx + sin * cy, cy - sin * cx - cos * cy];
  return {
    image: sample(image, image.width, image.height, back),
    toOriginal: compose(toOriginal, back),
  };
}

/** The band of the page `rows` high that holds the most ink: the strip that shows which way up the page is. */
export function busiestStrip(image: GrayImage, rows: number): GrayImage {
  const { width, height, data } = image;
  if (height <= rows) return image;
  const dark = new Uint32Array(height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[y * width + x]! < INK) dark[y]!++;
  let sum = 0;
  for (let y = 0; y < rows; y++) sum += dark[y]!;
  let best = { from: 0, sum };
  for (let from = 1; from + rows <= height; from++) {
    sum += dark[from + rows - 1]! - dark[from - 1]!;
    if (sum > best.sum) best = { from, sum };
  }
  return { width, height: rows, data: data.subarray(best.from * width, (best.from + rows) * width) };
}

/** A photo as its EXIF orientation says to show it; word boxes are on the picture as shown. */
export function turnByExif(image: GrayImage, orientation: number): GrayImage {
  const mirrored = [2, 4, 5, 7].includes(orientation);
  const degrees =
    orientation === 3 || orientation === 4
      ? 180
      : orientation === 6 || orientation === 7
        ? 90
        : orientation === 8 || orientation === 5
          ? 270
          : 0;
  const source = mirrored ? mirror(image) : image;
  return turn({ image: source, toOriginal: IDENTITY }, degrees).image;
}

function mirror({ width, height, data }: GrayImage): GrayImage {
  const out = blank(width, height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) out.data[y * width + x] = data[y * width + width - 1 - x]!;
  return out;
}
