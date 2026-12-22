-- IMP-18@import FR 4: the stable identifier of the bank's operation (FITID, the bank's reference of CAMT and MT940, the
-- identifier in JSON), kept as its SHA-256, so a later file's row of the same operation in the same account is its
-- duplicate. Never the identifier's text, and never masked before the digest (a mask would join two operations).
--
-- Null — the format has no identifier (every row written before this migration, a manual one, CSV and XLSX).
--
-- Expand only: one nullable column with a CHECK that every row of the previous code passes (it never writes the
-- column). No index: it is read with the rows of the import plan's window.
ALTER TABLE transactions ADD COLUMN operation_key text
  CHECK (operation_key IS NULL OR (source = 'imported' AND operation_key ~ '^[0-9a-f]{64}$'));
