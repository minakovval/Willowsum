// Application layer of ocr: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export { recognizePage } from "./recognize.ts";
export type { Engine, OcrPage } from "./recognize.ts";
