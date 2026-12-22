// Public interface of the ocr module (ARC-01 FR 2). Other modules import only this file.
import { defineModule } from "../../platform/modules/define.ts";

export const ocrModule = defineModule({
  name: "ocr",
  publishes: [],
  consumes: [],
});

export { isolatedOcrReader } from "./adapters/index.ts";
export type { OcrReader, OcrReaderOptions, OcrResult, OcrSource } from "./adapters/index.ts";
export type { OcrPage } from "./application/index.ts";
export { OCR_LIMITS, OcrError, PACK_OF } from "./domain/index.ts";
export type { Box, GrayImage, OcrPack, OcrRefusal, OcrWord } from "./domain/index.ts";
