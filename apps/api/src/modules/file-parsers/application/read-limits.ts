/**
 * The size bound of a statement file's reading (IMP-01@PoC FR 13): a delimited file of at most 100 MiB, and an XLSX book
 * whose first sheet, read as text, is no larger (IMP-06@PoC FR 1: the same limits as a CSV).
 */
export const READ_LIMITS = {
  /** IMP-01@PoC FR 13 (file-storage's `FILE_LIMITS.fileBytes`). */
  fileBytes: 100 * 1024 * 1024,
  /**
   * IMP-01@PoC FR 13: an XLSX book's shared strings part (`xl/sharedStrings.xml`) unpacked, checked against the part's
   * declared size before it is unpacked and again while it is unpacked. Room for the 100 MiB of a sheet's text with its
   * markup and escapes, well under the package's 512 MiB (file-storage's `FILE_LIMITS.zipUnpackedBytes`).
   */
  sharedStringsBytes: 160 * 1024 * 1024,
} as const;

export class FileTooLargeError extends Error {
  readonly limit = READ_LIMITS.fileBytes;
  constructor() {
    super("file too large");
    this.name = "FileTooLargeError";
  }
}
