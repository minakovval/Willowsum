import { createHash } from "node:crypto";
import {
  fingerprintForAccount as fingerprintForAccountWith,
  fingerprintRows as fingerprintRowsWith,
  sheetFingerprint as sheetFingerprintWith,
  type SheetRow,
} from "../domain/index.ts";

/** Lower-case hex SHA-256 of the UTF-8 text, by `node:crypto` (the domain holds no cryptography: ARC-01 FR 5, NFR-15 FR 24). */
export const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * IMP-18@import FR 4: the digest of a stable operation identifier (FITID, the bank's reference of CAMT and MT940, the
 * identifier in JSON) as the plan compares and the books keep it — the whole text, outer spaces aside, case kept; never
 * masked first, so two identifiers never collapse into one. Null — the row has none, or the format prints a word that
 * says so (`NO_IDENTIFIER`).
 */
export const operationKey = (identifier: string | null | undefined): string | null => {
  const text = identifier?.trim();
  return text && !NO_IDENTIFIER.has(text.replace(/\s+/gu, "").toUpperCase()) ? sha256Hex(text) : null;
};

/** MT940 «NONREF», CAMT «NOTPROVIDED»: the bank gave no reference, so two such rows are not one operation. */
const NO_IDENTIFIER = new Set(["NONREF", "NOTPROVIDED"]);

/** The fingerprint of the row's `occurrence`-th appearance (IMP-18@main-flows FR 1, FR 2). */
export const sheetFingerprint = (row: SheetRow, occurrence: number): string =>
  sheetFingerprintWith(row, occurrence, sha256Hex);

/** The fingerprints of a table's rows in the order given. */
export const fingerprintRows = (rows: readonly SheetRow[]): readonly string[] =>
  fingerprintRowsWith(rows, sha256Hex);

/** IMP-04@main-flows FR 3: the same row's fingerprint in `accountId`; null — not a fingerprint of this version. */
export const fingerprintForAccount = (fingerprint: string, accountId: string): string | null =>
  fingerprintForAccountWith(fingerprint, accountId, sha256Hex);
