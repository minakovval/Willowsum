import { runIsolated } from "../../../../platform/process/isolated.ts";
import { turnsOf } from "../../../../platform/process/turns.ts";
import { PDF_LIMITS, type PageImage, type PdfText } from "../../domain/index.ts";

/**
 * Reading a PDF's text layer in an isolated worker (IMP-12@import FR 2, FR 13; IMP-01@import FR 16): the same platform
 * runner as the statement parse, with a limit that also covers the memory outside the heap. Every ceiling is a refusal
 * with its own code; a part of a document is never returned.
 */
export type PdfRefusal =
  "FILE_TOO_LARGE" | "TOO_MANY_PAGES" | "TOO_COMPLEX" | "MEMORY" | "TIMEOUT" | "ENCRYPTED" | "CORRUPTED";

export class PdfReadError extends Error {
  readonly code: PdfRefusal;
  constructor(code: PdfRefusal) {
    super(code);
    this.name = "PdfReadError";
    this.code = code;
  }
}

/** The page is not one picture (strips, a stencil, outlines, a picture over the ceiling): it cannot be recognised. */
export class PdfPictureError extends Error {
  readonly code = "NO_PAGE_PICTURE";
  constructor() {
    super("NO_PAGE_PICTURE");
    this.name = "PdfPictureError";
  }
}

export interface PdfReader {
  /** The pages with their words, or a `PdfReadError`. The result holds the file's text: never log or audit it. */
  readPdf(bytes: Uint8Array): Promise<PdfText>;
  /** The picture of one `scan` page (from 1) for recognition, or a `PdfPictureError` or `PdfReadError`. */
  readPicture(bytes: Uint8Array, page: number): Promise<PageImage>;
}

export interface PdfReaderOptions {
  readonly memoryMb?: number;
  readonly totalMemoryMb?: number;
  readonly timeoutMs?: number;
  /** The worker script; tests pass one that misbehaves on purpose. */
  readonly workerUrl?: URL;
}

const WORKER_URL = new URL("./pdf-worker.ts", import.meta.url);
const FAULTS: ReadonlySet<string> = new Set([
  "TOO_MANY_PAGES",
  "TOO_COMPLEX",
  "ENCRYPTED",
  "CORRUPTED",
] satisfies PdfRefusal[]);

export function isolatedPdfReader(options: PdfReaderOptions = {}): PdfReader {
  const limits = {
    memoryMb: options.memoryMb ?? PDF_LIMITS.memoryMb,
    totalMemoryMb: options.totalMemoryMb ?? PDF_LIMITS.totalMemoryMb,
    timeoutMs: options.timeoutMs ?? PDF_LIMITS.timeoutMs,
  };
  const url = options.workerUrl ?? WORKER_URL;
  const slots = turnsOf(1);
  async function run<T>(bytes: Uint8Array, picture?: number): Promise<T> {
    if (bytes.byteLength > PDF_LIMITS.fileBytes) throw new PdfReadError("FILE_TOO_LARGE");
    return slots.run(async () => {
      const copy = new Uint8Array(bytes);
      const outcome = await runIsolated<T>(url, { bytes: copy, picture }, [copy.buffer], limits);
      if (outcome.ok) return outcome.value;
      if (outcome.failure === "memory") throw new PdfReadError("MEMORY");
      if (outcome.failure === "timeout") throw new PdfReadError("TIMEOUT");
      if (outcome.failure === "refused" && outcome.code === "NO_PAGE_PICTURE") throw new PdfPictureError();
      if (outcome.failure === "refused" && FAULTS.has(outcome.code))
        throw new PdfReadError(outcome.code as PdfRefusal);
      throw new PdfReadError("CORRUPTED");
    });
  }
  return {
    readPdf: (bytes) => run<PdfText>(bytes),
    readPicture: (bytes, page) => run<PageImage>(bytes, page),
  };
}
