import { runIsolated } from "../../../../platform/process/isolated.ts";
import { turnsOf } from "../../../../platform/process/turns.ts";
import type { OcrPage } from "../../application/index.ts";
import {
  checkDimensions,
  OCR_LIMITS,
  OcrError,
  packsForHint,
  pictureHeader,
  type GrayImage,
  type OcrRefusal,
} from "../../domain/index.ts";

/** A page to read: one picture of an uploaded file, or the pixels of a scanned PDF page. */
export type OcrSource =
  | { readonly kind: "file"; readonly bytes: Uint8Array; readonly page?: number }
  | { readonly kind: "pixels"; readonly image: GrayImage };

export interface OcrJob {
  readonly source: OcrSource;
  /** ISO 639-1 codes of the hinted languages; none — the script is found on the page. */
  readonly languages?: readonly string[] | undefined;
}

export interface OcrResult extends OcrPage {
  /** Pictures in the file (a TIFF may hold several). */
  readonly pages: number;
}

export interface OcrReader {
  /** The page's words, or an `OcrError`. The result holds the file's text: never log or audit it. */
  recognize(source: OcrSource, options?: { readonly languages?: readonly string[] }): Promise<OcrResult>;
}

export interface OcrReaderOptions {
  readonly memoryMb?: number;
  readonly totalMemoryMb?: number;
  readonly timeoutMs?: number;
  /** The worker script; tests pass one that misbehaves on purpose. */
  readonly workerUrl?: URL;
}

const WORKER_URL = new URL("./ocr-worker.ts", import.meta.url);
const REFUSALS: ReadonlySet<string> = new Set([
  "OCR_UNAVAILABLE",
  "LANGUAGE_UNAVAILABLE",
  "IMAGE_TOO_LARGE",
  "FILE_TOO_LARGE",
  "UNSUPPORTED_FORMAT",
  "CORRUPTED",
] satisfies OcrRefusal[]);

export function isolatedOcrReader(options: OcrReaderOptions = {}): OcrReader {
  const limits = {
    memoryMb: options.memoryMb ?? OCR_LIMITS.memoryMb,
    totalMemoryMb: options.totalMemoryMb ?? OCR_LIMITS.totalMemoryMb,
    timeoutMs: options.timeoutMs ?? OCR_LIMITS.timeoutMs,
  };
  const url = options.workerUrl ?? WORKER_URL;
  const slots = turnsOf(1);
  return {
    async recognize(source, { languages } = {}) {
      // What can be refused from the header is refused before a thread or a byte of memory is spent.
      if (languages?.length) packsForHint(languages);
      if (source.kind === "file") pictureHeader(source.bytes, source.page);
      else {
        const { width, height, data } = source.image;
        checkDimensions(width, height);
        if (data.length !== width * height) throw new OcrError("CORRUPTED");
      }
      return slots.run(async () => {
        const outcome = await runIsolated<OcrResult>(url, { source, languages } satisfies OcrJob, [], limits);
        if (outcome.ok) return outcome.value;
        if (outcome.failure === "memory") throw new OcrError("MEMORY");
        if (outcome.failure === "timeout") throw new OcrError("TIMEOUT");
        if (outcome.failure === "refused" && REFUSALS.has(outcome.code))
          throw new OcrError(outcome.code as OcrRefusal);
        throw new OcrError("CORRUPTED");
      });
    },
  };
}
