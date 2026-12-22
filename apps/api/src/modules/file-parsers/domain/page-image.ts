// The picture of a scanned PDF page as grey pixels (IMP-13@import FR 1): pure functions over what pdf.js unpacked.

/** An image as pdf.js hands it over: kind 1 — one bit a pixel (1 is white), 2 — RGB, 3 — RGBA. */
export interface RawImage {
  readonly width: number;
  readonly height: number;
  readonly kind?: number;
  readonly data?: Uint8Array | Uint8ClampedArray;
}

/** A page that does not give one picture of itself. */
export class NoPagePictureError extends Error {
  readonly code = "NO_PAGE_PICTURE";
  constructor() {
    super("NO_PAGE_PICTURE");
    this.name = "NoPagePictureError";
  }
}

export interface PageImage {
  readonly width: number;
  readonly height: number;
  /** 8-bit grey, row by row. */
  readonly data: Uint8Array;
}

function greyOf({ width, height, kind, data }: Required<RawImage>): Uint8Array | null {
  const grey = new Uint8Array(width * height);
  if (kind === 1) {
    const stride = (width + 7) >> 3;
    if (data.length < stride * height) return null;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        grey[y * width + x] = (data[y * stride + (x >> 3)]! >> (7 - (x % 8))) & 1 ? 255 : 0;
    return grey;
  }
  const size = kind === 2 ? 3 : kind === 3 ? 4 : 0;
  if (size === 0 || data.length < width * height * size) return null;
  for (let i = 0; i < grey.length; i++) {
    const at = i * size;
    grey[i] = (data[at]! * 299 + data[at + 1]! * 587 + data[at + 2]! * 114) / 1000;
  }
  return grey;
}

/**
 * The image as the page shows it. `matrix` draws the unit square of the image on the shown page (y down), the image's
 * first row at the square's top: its turns and mirrorings are applied, a slope is left to the deskew.
 */
export function pageImage(
  image: RawImage | null,
  matrix: readonly [number, number, number, number, number, number],
): PageImage {
  const grey = image?.data && image.kind ? greyOf(image as Required<RawImage>) : null;
  if (!image || !grey) throw new NoPagePictureError();
  const { width: w, height: h } = image;
  const [a, b, c, d] = matrix;
  // Where one step right and one step down in the image go on the page.
  const swapped = Math.abs(b) > Math.abs(a);
  const right = Math.sign(swapped ? b : a);
  const down = Math.sign(swapped ? -c : -d);
  const [width, height] = swapped ? [h, w] : [w, h];
  const data = new Uint8Array(width * height);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const along = right < 0 ? w - 1 - i : i;
      const across = down < 0 ? h - 1 - j : j;
      const [x, y] = swapped ? [across, along] : [along, across];
      data[y * width + x] = grey[j * w + i]!;
    }
  return { width, height, data };
}
