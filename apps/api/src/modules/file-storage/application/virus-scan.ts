/**
 * The virus check of an uploaded file (BUD-13@import FR 4, IMP-19@import FR 6, NFR-01 FR 19). The port answers only
 * «clean» or «infected»; anything else — no checker, a timeout, a broken answer — is a failure, and a file whose check
 * failed is never stored, so it is never available (closed by default).
 */
export type ScanVerdict = "clean" | "infected";

export interface VirusScanner {
  /** «clean» only when the whole content was checked; rejects when it could not be. */
  scan(bytes: Uint8Array): Promise<ScanVerdict>;
}

/** The file could not be checked (IMP-19@import FR 6): nothing of it was stored, the upload may be repeated. */
export class FileScanUnavailableError extends Error {
  constructor() {
    super("The virus check is unavailable");
    this.name = "FileScanUnavailableError";
  }
}

/** Runs the check; a failed or odd answer is `FileScanUnavailableError`, never «clean». The cause is not kept. */
export async function scanFile(scanner: VirusScanner, bytes: Uint8Array): Promise<ScanVerdict> {
  let verdict: ScanVerdict;
  try {
    verdict = await scanner.scan(bytes);
  } catch {
    throw new FileScanUnavailableError();
  }
  if (verdict !== "clean" && verdict !== "infected") throw new FileScanUnavailableError();
  return verdict;
}
