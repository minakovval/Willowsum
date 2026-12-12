-- NFR-05@main-flows FR 1 (G10 part 2; IMP-18@main-flows FR 1): the fingerprint of the table row an imported transaction
-- came from, kept apart from the bank's values and from the person's changes (a merge with a statement row never
-- changes it). The provenance of a record (`GET /v1/transactions/{id}/provenance`) shows it beside the statement's
-- external identifier (`external_id`, 0021) and the list of fields changed by hand (`manual_fields`, 0021).
--
-- Null — the row has no table source (every row written before this migration, a manual one, a statement row). A
-- fingerprint is a hash the importer computes (letters, digits, `:`, `_`, `-`), 8–200 characters; never the row's text.
--
-- Expand only: one nullable column with a CHECK that every row of the previous code passes (it never writes the
-- column). No index: it is read with the row by its key.
ALTER TABLE transactions ADD COLUMN sheet_fingerprint text
  CHECK (sheet_fingerprint IS NULL OR (source = 'imported' AND sheet_fingerprint ~ '^[A-Za-z0-9:_-]{8,200}$'));
