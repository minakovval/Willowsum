// Application layer of file-storage: use cases, transactions, permission checks (ARC-01 FR 5).
// Uses ports; adapters are wired in ../index.ts.
export {
  cleanFileName,
  FILE_KINDS,
  FileNotFoundError,
  findFile,
  linkFile,
  openLink,
  OPEN_ARCHIVES_MAX,
  receiveFiles,
  readFile,
  removeFile,
  spaceUsage,
  storeFile,
} from "./files.ts";
export type {
  Download,
  FileCrypto,
  FileInspection,
  FileKind,
  FileObjects,
  FilesAudit,
  FilesDeps,
  FilesStore,
  FilesTx,
  Received,
  ReceivedFile,
  StoredFile,
  StoreRequest,
} from "./files.ts";
export { linkKey, signLink, signSubject, verifyLink, verifySubject } from "./signed-link.ts";
export type { LinkKey } from "./signed-link.ts";
export { FileScanUnavailableError, reportingScanner, ScanFailure, scanFile } from "./virus-scan.ts";
export type { ScanFailureReason, ScanVerdict, VirusScanner } from "./virus-scan.ts";
export { UploadMemoryBusyError, uploadBudget, uploadMemory } from "./upload-budget.ts";
export type { UploadBudget, UploadMemory } from "./upload-budget.ts";
