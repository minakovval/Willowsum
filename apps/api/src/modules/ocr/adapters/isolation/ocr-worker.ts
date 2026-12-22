// The OCR worker (IMP-13@import FR 1): decodes and reads one page in its own thread with its own memory and time
// limits. It answers once: the words, or the code of the refusal. It never logs.
import { parentPort, workerData } from "node:worker_threads";
import { answerFromWorker } from "../../../../platform/process/isolated.ts";
import { recognizePage } from "../../application/index.ts";
import { OcrError, pictureHeader, turnByExif } from "../../domain/index.ts";
import { tesseractEngine } from "../tesseract/engine.ts";
import type { OcrJob } from "./ocr-run.ts";

const { source, languages } = workerData as OcrJob;

await answerFromWorker(
  (message) => parentPort!.postMessage(message),
  async () => {
    const header = source.kind === "file" ? pictureHeader(source.bytes, source.page) : null;
    const engine = await tesseractEngine();
    if (source.kind === "pixels")
      return { pages: 1, ...(await recognizePage(source.image, engine, languages)) };
    const image = turnByExif(engine.decode(header!), header!.orientation);
    return { pages: header!.pages, ...(await recognizePage(image, engine, languages)) };
  },
  (error) => (error instanceof OcrError ? error.code : "CORRUPTED"),
);
