/**
 * The size bound of a statement file's reading (IMP-01@PoC FR 13): a delimited file of at most 25 MiB, and an XLSX book
 * whose first sheet, read as text, is no larger (IMP-06@PoC FR 1: the same limits as a CSV).
 */
export const READ_LIMITS = {
  /** IMP-01@PoC FR 13 (file-storage's `FILE_LIMITS.fileBytes`). */
  fileBytes: 25 * 1024 * 1024,
} as const;

export class FileTooLargeError extends Error {
  readonly limit = READ_LIMITS.fileBytes;
  constructor() {
    super("file too large");
    this.name = "FileTooLargeError";
  }
}
