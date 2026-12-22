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

/** Why a check failed: a code for the log (`error.type`, a class-like name the redaction keeps), never a file's name, content or address. */
export type ScanFailureReason =
  "NoChecker" | "TooLarge" | "Connect" | "Timeout" | "Closed" | "Answer" | "Unknown";

/** A checker's failure with its reason code. */
export class ScanFailure extends Error {
  readonly reason: ScanFailureReason;

  constructor(reason: ScanFailureReason, message: string) {
    super(message);
    this.reason = reason;
    this.name = "ScanFailure";
  }
}

/** The same checker, telling `report` the reason code of every check that fails. */
export function reportingScanner(
  scanner: VirusScanner,
  report: (reason: ScanFailureReason) => void,
): VirusScanner {
  return {
    async scan(bytes) {
      try {
        return await scanner.scan(bytes);
      } catch (error) {
        report(error instanceof ScanFailure ? error.reason : "Unknown");
        throw error;
      }
    },
  };
}

/** The file could not be checked (IMP-19@import FR 6): nothing of it was stored, the upload may be repeated. */
export class FileScanUnavailableError extends Error {
  constructor() {
    super("The virus check is unavailable");
    this.name = "FileScanUnavailableError";
  }
}

/** Runs the check; a failed or odd answer is `FileScanUnavailableError`, never «clean». The cause stays with `reportingScanner`. */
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
