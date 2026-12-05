-- NFR-05@PoC v2 FR 7 (wave 6 row 6; owner decision 2026-12-04: the imported-records part): every imported record has an
-- external identifier, its source, the date of its import and the list of its fields changed by hand. The source is
-- `source` = 'imported' with the batch, file and row (`import_batch_id`, `import_file_id`, `import_row`, 0009, 0010);
-- the date of the import is `created_at` (the apply step writes the row). New here:
--
-- `manual_fields`: the fields a person changed on an imported row (application/manual-fields.ts names them); an automatic
-- write — a later batch, the bank's posted row that replaces a pending one, a rule — keeps the person's value of each.
-- At most the ten names the check lists (ARC-05: bounded); a manual row keeps it empty (every field of it is the
-- person's).
-- `external_id`: the row's identifier in its source, derived — the bank's reference when the statement has one
-- (`ref:<reference>`), else the file and row it came from (`<file>#<row>`); null for a row entered by hand.
--
-- Expand only: a column with a default (the previous code never writes it, and the default passes the check; its
-- updates leave it as it is) and a generated column (never written by any code). No backfill: a row imported before
-- this migration has no manual changes recorded.
ALTER TABLE transactions ADD COLUMN manual_fields text[] NOT NULL DEFAULT '{}'
  CHECK (manual_fields <@ ARRAY['account', 'amount', 'date', 'counterparty', 'description', 'status', 'note', 'tags',
                                'oneOff', 'split']::text[]
         AND cardinality(manual_fields) <= 10);
ALTER TABLE transactions ADD COLUMN external_id text GENERATED ALWAYS AS (
  CASE WHEN source = 'imported'
       THEN coalesce('ref:' || bank_reference, import_file_id::text || '#' || import_row::text)
  END) STORED;
