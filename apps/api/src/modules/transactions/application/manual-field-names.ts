/**
 * NFR-05@PoC v2 FR 7: the fields of an imported transaction a person can change by hand (0021_manual_fields.sql lists
 * the same names). The module records which of them a person changed, so an automatic write keeps the person's value.
 */
export const MANUAL_FIELDS = [
  "account",
  "amount",
  "date",
  "counterparty",
  "description",
  "status",
  "note",
  "tags",
  "oneOff",
  "split",
] as const;
export type ManualField = (typeof MANUAL_FIELDS)[number];
