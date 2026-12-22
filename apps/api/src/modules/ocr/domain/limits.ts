// Ceilings of one page of recognition (IMP-13@import FR 2, FR 9): over one the page is refused, never cut.

export const OCR_LIMITS = {
  /** The same as one statement file. */
  fileBytes: 25 * 1024 * 1024,
  /** Pixels of a picture as its header declares them, checked before anything is unpacked. */
  pixels: 40_000_000,
  side: 10_000,
  /** FR 2: the longer side a page is scaled to. */
  workingSide: 3300,
  /** Pictures inside one TIFF. */
  tiffPages: 100,
  timeoutMs: 90_000,
  memoryMb: 512,
  totalMemoryMb: 3072,
} as const;

/** Why a page is not recognised. The codes are the i18n keys `import.refused.<code>`. */
export type OcrRefusal =
  | "OCR_UNAVAILABLE"
  | "LANGUAGE_UNAVAILABLE"
  | "IMAGE_TOO_LARGE"
  | "FILE_TOO_LARGE"
  | "UNSUPPORTED_FORMAT"
  | "CORRUPTED"
  | "MEMORY"
  | "TIMEOUT";

/** Carries a code only: nothing of the picture or its text is ever in a message. */
export class OcrError extends Error {
  readonly code: OcrRefusal;
  constructor(code: OcrRefusal) {
    super(code);
    this.name = "OcrError";
    this.code = code;
  }
}

export function checkDimensions(width: number, height: number): void {
  if (width < 1 || height < 1) throw new OcrError("CORRUPTED");
  if (width > OCR_LIMITS.side || height > OCR_LIMITS.side || width * height > OCR_LIMITS.pixels)
    throw new OcrError("IMAGE_TOO_LARGE");
}
