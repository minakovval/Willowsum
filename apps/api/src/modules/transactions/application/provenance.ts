import { shownIdentifier } from "../domain/index.ts";
import type { ManualField } from "./manual-field-names.ts";

/**
 * NFR-05@main-flows FR 1: where a record came from, as the API shows it (`GET /v1/transactions/{id}/provenance`).
 * One entry in `sources` per source the record holds: `statement` with the external identifier the bank gave it
 * (its reference, else the file and row), `table` with the fingerprint of the table row (0024). A record merged from
 * both has both; they are never folded into one value (IMP-18 FR 1).
 */
export type ProvenanceSource =
  | { readonly kind: "statement"; readonly externalId: string }
  | { readonly kind: "table"; readonly fingerprint: string };

export interface Provenance {
  /** `manual`: entered by hand (no sources, no import date); `imported`: written by an import. */
  readonly origin: "manual" | "imported";
  /** The statement's external identifier, or null; the same value as in `sources`. */
  readonly externalId: string | null;
  /** The table row's fingerprint, or null; the same value as in `sources`. */
  readonly sheetFingerprint: string | null;
  readonly sources: readonly ProvenanceSource[];
  /** ISO 8601 UTC: when the record was written by the import; null for a manual one. */
  readonly importedAt: string | null;
  /** The fields a person changed by hand (in the fixed order of the list); empty for a manual record. */
  readonly manualFields: readonly ManualField[];
  /** IMP-01@import FR 24: the counterparty's IBAN as «…1234»; null — none. */
  readonly counterpartyIban: string | null;
  /** The counterparty's code: a ЄДРПОУ in full, a personal one as «…1234» or «•••» (shorter than 8); null — none. */
  readonly counterpartyCode: string | null;
}

/** What the store reads of the row for its provenance. */
export interface ProvenanceRow {
  readonly source: "manual" | "imported";
  readonly bankReference: string | null;
  /** The generated `external_id` (0021): the bank's reference as `ref:<reference>`, else `<file>#<row>`. */
  readonly externalId: string | null;
  readonly sheetFingerprint: string | null;
  readonly createdAt: string;
  readonly manualFields: readonly ManualField[];
  /** IMP-01@import FR 24: what of the counterparty's IBAN and code may be shown; the sealed values are not read. */
  readonly ibanTail: string | null;
  readonly code: { readonly public: string | null; readonly tail: string | null } | null;
}

/**
 * The provenance of a row. A row with a table fingerprint and no bank reference came from the table alone, so it has
 * no statement source; every other imported row has the statement's.
 */
export function provenanceOf(row: ProvenanceRow): Provenance {
  if (row.source === "manual")
    return {
      origin: "manual",
      externalId: null,
      sheetFingerprint: null,
      sources: [],
      importedAt: null,
      manualFields: [],
      counterpartyIban: null,
      counterpartyCode: null,
    };
  const statement =
    row.externalId !== null && (row.bankReference !== null || row.sheetFingerprint === null)
      ? row.externalId
      : null;
  const sources: ProvenanceSource[] = [];
  if (statement !== null) sources.push({ kind: "statement", externalId: statement });
  if (row.sheetFingerprint !== null) sources.push({ kind: "table", fingerprint: row.sheetFingerprint });
  return {
    origin: "imported",
    externalId: statement,
    sheetFingerprint: row.sheetFingerprint,
    sources,
    importedAt: row.createdAt,
    manualFields: row.manualFields,
    counterpartyIban: row.ibanTail === null ? null : shownIdentifier(row.ibanTail),
    counterpartyCode: row.code === null ? null : (row.code.public ?? shownIdentifier(row.code.tail)),
  };
}
