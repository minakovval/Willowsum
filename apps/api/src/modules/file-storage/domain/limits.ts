/**
 * Technical limits of stored files (ARC-06@PoC FR 4, NFR-15@PoC FR 18, FR 31, IMP-01@PoC FR 13). They protect the
 * server and are the same for every plan: none of them is a plan limit (402 is never answered for them). Sizes are
 * binary units: «25 МБ» is 25 MiB, «100 ГБ» is 100 GiB (lead's decision, 2026-11-17: the more lenient reading).
 */
const MiB = 1024 * 1024;

export const FILE_LIMITS = Object.freeze({
  /** One file, counted on the request stream before buffering (ARC-06 FR 4, IMP-01 FR 13). */
  fileBytes: 100 * MiB,
  /** One attachment of a transaction (BUD-13@import FR 4: «до 20 МБ»). */
  attachmentBytes: 20 * MiB,
  /** One upload request, counted on the request stream (ARC-06 FR 4; IMP-01 FR 13: a batch is up to 150 MB). */
  requestBytes: 600 * MiB,
  /** A ZIP package (XLSX) after unpacking, all elements together (ARC-06 FR 4). */
  zipUnpackedBytes: 512 * MiB,
  /** Compression of one ZIP element, uncompressed : compressed (ARC-06 FR 4). */
  zipRatio: 100,
  /** Elements of one ZIP package (ARC-06 FR 4). */
  zipEntries: 1000,
  /** Every file of a space together (NFR-15 FR 31): 100 GiB. */
  spaceBytes: 100 * 1024 * MiB,
});

/**
 * IMP-01@import FR 16: an archive (ZIP or GZ, not a book) — nesting levels, file entries of all levels, bytes unpacked
 * over all levels, and compression of one entry. Each file of it then passes the ceilings of a single file.
 */
export const ARCHIVE_LIMITS = Object.freeze({
  depth: 3,
  entries: 200,
  unpackedBytes: 200 * MiB,
  ratio: 200,
});

/** IMP-01@PoC FR 13, IMP-19@main-flows FR 2: the ceilings of one statement file, checked while it is inspected at upload in its own worker and again when it is parsed. */
export const PARSE_CEILINGS = Object.freeze({
  /** Records of the file, all sheets together; every non-empty record counts, a header too. */
  rows: 100_000,
  /** Cells of the file, all sheets together. */
  cells: 10_000_000,
  /** Sheets of an XLS book. */
  xlsSheets: 20,
  /**
   * Inspection workers of one inspector at a time (ARC-06 FR 4: each takes up to `INSPECTION_LIMITS`); the others wait
   * their turn, in order — the same bound as file-parsers' parse workers (`PARSE_LIMITS.concurrent`).
   */
  concurrent: 2,
});

/**
 * ARC-06@PoC FR 4: the upload inspection worker (it runs inside the upload request) keeps its own limits, separate
 * from the parse ceilings of file-parsers (2 GiB, 10 min): it reads the file as a stream and needs no parse budget,
 * and shared limits allowed up to 8 GiB of worker heap in one process (lead's decision, 2026-12-12, #1612).
 */
export const INSPECTION_LIMITS = Object.freeze({
  /** Memory of one inspection worker (heap), MiB. */
  memoryMb: 512,
  /** Time of one inspection, ms. */
  timeoutMs: 60_000,
});

/** NFR-01 FR 4: a signed link lives at most 15 minutes. */
export const SIGNED_LINK_MAX_TTL_MS = 15 * 60 * 1000;
