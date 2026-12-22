// The only file that touches the PDF library (IMP-12@import FR 2): it runs in the reader's isolated worker and nowhere
// else (`imp12-pdf-worker-only.test.ts`). pdf.js reads the text of the pages; nothing is drawn, no script of the file
// is run (pdf.js runs PDF JavaScript only in its viewer's sandbox, which is not loaded), no font, attachment or link is
// fetched.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import {
  NoPagePictureError,
  pageImage,
  PDF_LIMITS,
  pdfPage,
  pdfWarnings,
  type PageImage,
  type RawImage,
  type PdfPage,
  type PdfRun,
  type PdfText,
} from "../../domain/index.ts";

export type PdfFault = "ENCRYPTED" | "CORRUPTED" | "TOO_MANY_PAGES" | "TOO_COMPLEX" | "NO_PAGE_PICTURE";

export class PdfFaultError extends Error {
  readonly code: PdfFault;
  constructor(code: PdfFault) {
    super(code);
    this.name = "PdfFaultError";
    this.code = code;
  }
}

/** The reader's fault for any error: a password is asked for, never called damage; everything unknown is damage. */
export function pdfFault(error: unknown): PdfFault {
  if (error instanceof PdfFaultError) return error.code;
  if (error instanceof NoPagePictureError) return "NO_PAGE_PICTURE";
  return error instanceof Error && error.name === "PasswordException" ? "ENCRYPTED" : "CORRUPTED";
}

const PACKAGE = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

/** Predefined character maps from the installed package, by name only; any other resource is refused. */
class LocalCharacterMaps {
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind !== "cMapUrl" || !/^[A-Za-z0-9-]+\.bcmap$/.test(filename))
      throw new Error("resource not allowed");
    return new Uint8Array(await readFile(join(PACKAGE, "cmaps", filename)));
  }
}

const DAMAGE = /(?:flate|lzw|brotli) stream|^Warning: loadFont - |^Warning: Font ".*" is not available/is;

/**
 * pdf.js reads past a damaged compressed stream, and past text whose font it cannot load, and only says so on the
 * console: a statement would silently lose rows.
 * The worker's console is therefore listened to, and never written anywhere.
 */
function listenForDamage(): () => boolean {
  let damaged = false;
  const hear = (...said: unknown[]) => {
    if (said.some((part) => typeof part === "string" && DAMAGE.test(part))) damaged = true;
  };
  console.log = console.info = console.warn = console.error = hear;
  return () => damaged;
}

/** A whole file ends with its end mark (a few bytes may follow it); a cut one does not. */
function endsWhole(bytes: Uint8Array): boolean {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).subarray(-2048).includes("%%EOF");
}

/** Every object the file can hold: numbers up to the largest one named by its tables, and those with a generation. */
function objectsOf(bytes: Uint8Array): { count: number; generations: { num: number; gen: number }[] } {
  const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  let count = 0;
  const generations: { num: number; gen: number }[] = [];
  const upTo = (last: number) => {
    if (last > PDF_LIMITS.objects) throw new PdfFaultError("TOO_COMPLEX");
    count = Math.max(count, last);
  };
  for (const [, size] of raw.matchAll(/\/Size\s{0,8}(\d{1,15})/g)) upTo(Number(size));
  for (const [, index] of raw.matchAll(/\/Index\s{0,8}\[([\d\s]{1,65536})\]/g)) {
    const numbers = index!.trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < numbers.length; i += 2) upTo(numbers[i]! + numbers[i + 1]!);
  }
  for (const [, num, gen] of raw.matchAll(/(?<!\d)(\d{1,10})\s{1,8}(\d{1,5})\s{1,8}obj\b/g)) {
    upTo(Number(num) + 1);
    if (Number(gen) > 0) generations.push({ num: Number(num), gen: Number(gen) });
  }
  return { count, generations };
}

/**
 * The pages the tree really holds. pdf.js takes the count the file declares when its last page is there, so a file that
 * declares fewer pages than it has would be cut silently: every object is asked for its place in the page tree.
 */
async function pagesInTree(pdf: PDFDocumentProxy, bytes: Uint8Array): Promise<number> {
  const { count, generations } = objectsOf(bytes);
  let pages = 0;
  const ask = async (ref: { num: number; gen: number }) => {
    const found = await pdf.getPageIndex(ref).then(
      () => true,
      () => false,
    );
    if (found && ++pages > PDF_LIMITS.pages) throw new PdfFaultError("TOO_MANY_PAGES");
  };
  for (let num = 1; num < count; num++) await ask({ num, gen: 0 });
  for (const ref of generations) await ask(ref);
  return pages;
}

async function hasActiveContent(pdf: PDFDocumentProxy): Promise<boolean> {
  if ((await pdf.hasJSActions()) || (await pdf.getJSActions()) || (await pdf.getAttachments())) return true;
  return (await pdf.getOpenAction())?.has("action") ?? false;
}

async function pageHasActiveContent(page: PDFPageProxy): Promise<boolean> {
  if (await page.getJSActions()) return true;
  const annotations = (await page.getAnnotations()) as Record<string, unknown>[];
  return annotations.some((annotation) => annotation.actions || annotation.action || annotation.file);
}

type Matrix = [number, number, number, number, number, number];
const times = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

async function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  // Both parts of pdf.js run in this thread: without this it would try to start a worker of its own.
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker =
    await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  return await getDocument({
    // pdf.js takes the buffer over; `bytes` stay for the count of pages.
    data: bytes.slice(),
    verbosity: VerbosityLevel.INFOS,
    stopAtErrors: true,
    enableXfa: false,
    useWasm: false,
    useWorkerFetch: false,
    useSystemFonts: false,
    disableFontFace: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    // A larger picture is not unpacked (IMP-13@import FR 2).
    maxImageSize: PDF_LIMITS.imagePixels,
    cMapUrl: "local/",
    BinaryDataFactory: LocalCharacterMaps,
  }).promise;
}

/** The document's text as pages of words, or a `PdfFaultError`; `bytes` are at most `PDF_LIMITS.fileBytes`. */
export async function readPdf(bytes: Uint8Array): Promise<PdfText> {
  const damaged = listenForDamage();
  if (!endsWhole(bytes)) throw new PdfFaultError("CORRUPTED");
  const pdf = await openPdf(bytes);
  if (pdf.numPages > PDF_LIMITS.pages) throw new PdfFaultError("TOO_MANY_PAGES");
  if ((await pagesInTree(pdf, bytes)) !== pdf.numPages) throw new PdfFaultError("CORRUPTED");

  let active = await hasActiveContent(pdf);
  let characters = 0;
  let words = 0;
  const pages: PdfPage[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    const page = await pdf.getPage(number);
    const view = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();
    const runs: PdfRun[] = [];
    for (const item of items) {
      if (!("str" in item) || item.str.trim() === "") continue;
      characters += item.str.length;
      if (characters > PDF_LIMITS.characters) throw new PdfFaultError("TOO_COMPLEX");
      const at = times(view.transform as Matrix, item.transform as Matrix);
      runs.push({
        text: item.str,
        rtl: item.dir === "rtl",
        x: at[4],
        y: at[5],
        width: item.width,
        height: Math.hypot(at[2], at[3]),
        angle: Math.round((Math.atan2(at[1], at[0]) * 180) / Math.PI),
      });
    }
    active ||= await pageHasActiveContent(page);
    const read = pdfPage(number, view.width, view.height, runs);
    words += read.words.length;
    if (words > PDF_LIMITS.words) throw new PdfFaultError("TOO_COMPLEX");
    pages.push(read);
    page.cleanup();
  }
  if (damaged()) throw new PdfFaultError("CORRUPTED");
  return { pages, warnings: pdfWarnings(pages, active) };
}

/**
 * The picture of a scanned page (IMP-13@import FR 1): the largest image the page draws, when it covers at least half of
 * the page, in grey and standing as the page shows it. A page drawn any other way (strips, stencils, vector outlines)
 * has no picture to give. Nothing is rendered.
 */
export async function readPdfPicture(bytes: Uint8Array, number: number): Promise<PageImage> {
  const damaged = listenForDamage();
  if (!endsWhole(bytes)) throw new PdfFaultError("CORRUPTED");
  const pdf = await openPdf(bytes);
  if (number < 1 || number > pdf.numPages || pdf.numPages > PDF_LIMITS.pages)
    throw new PdfFaultError("CORRUPTED");
  const { OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const page = await pdf.getPage(number);
  const view = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  let matrix = view.transform as Matrix;
  const saved: Matrix[] = [];
  let best: { id: string; matrix: Matrix; area: number } | undefined;
  for (const [i, fn] of fnArray.entries()) {
    const args = argsArray[i] as unknown[];
    if (fn === OPS.save) saved.push(matrix);
    else if (fn === OPS.restore) matrix = saved.pop() ?? matrix;
    else if (fn === OPS.transform) matrix = times(matrix, args as Matrix);
    else if (fn === OPS.paintFormXObjectBegin) {
      saved.push(matrix);
      if (args[0]) matrix = times(matrix, args[0] as Matrix);
    } else if (fn === OPS.paintFormXObjectEnd) matrix = saved.pop() ?? matrix;
    else if (fn === OPS.paintImageXObject) {
      const area = Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]);
      if (!best || area > best.area) best = { id: args[0] as string, matrix, area };
    }
  }
  if (!best || best.area < (view.width * view.height) / 2) throw new PdfFaultError("NO_PAGE_PICTURE");
  const objects = best.id.startsWith("g_") ? page.commonObjs : page.objs;
  const id = best.id;
  const found = await new Promise<unknown>((resolve) => objects.get(id, resolve));
  if (damaged()) throw new PdfFaultError("CORRUPTED");
  return pageImage(found as RawImage | null, best.matrix);
}
