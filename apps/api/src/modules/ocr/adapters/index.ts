// Adapters of ocr: database (ModuleDatabase, schema «ocr»), HTTP, external services, and the isolated OCR worker.
export { isolatedOcrReader } from "./isolation/ocr-run.ts";
export type { OcrReader, OcrReaderOptions, OcrResult, OcrSource } from "./isolation/ocr-run.ts";
