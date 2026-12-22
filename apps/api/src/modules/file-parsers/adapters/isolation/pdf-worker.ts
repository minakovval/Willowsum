// The PDF worker of file-parsers (IMP-12@import FR 2, FR 13): reads one PDF's text layer, or one page's picture
// (IMP-13@import FR 1), in its own thread with its own
// memory and time limits. It answers once: the pages, or the code of the refusal. It never logs.
import { parentPort, workerData } from "node:worker_threads";
import { answerFromWorker } from "../../../../platform/process/isolated.ts";
import type { PageImage, PdfText } from "../../domain/index.ts";
import { pdfFault, readPdf, readPdfPicture } from "../pdf/read-pdf.ts";

const { bytes, picture } = workerData as { bytes: Uint8Array; picture?: number };

await answerFromWorker<PdfText | PageImage>(
  (message) => parentPort!.postMessage(message),
  () => (picture === undefined ? readPdf(bytes) : readPdfPicture(bytes, picture)),
  pdfFault,
);
