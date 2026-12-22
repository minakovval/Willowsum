// The PDF worker of file-parsers (IMP-12@import FR 2, FR 13): reads one PDF's text layer in its own thread with its own
// memory and time limits. It answers once: the pages, or the code of the refusal. It never logs.
import { parentPort, workerData } from "node:worker_threads";
import { answerFromWorker } from "../../../../platform/process/isolated.ts";
import { pdfFault, readPdf } from "../pdf/read-pdf.ts";

const { bytes } = workerData as { bytes: Uint8Array };

await answerFromWorker(
  (message) => parentPort!.postMessage(message),
  () => readPdf(bytes),
  pdfFault,
);
