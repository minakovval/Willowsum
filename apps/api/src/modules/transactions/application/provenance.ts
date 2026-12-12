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
  };
}
