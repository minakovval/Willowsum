-- IMP-04@main-flows FR 7, AC12 (#1706): «Відмінити» of a deleted transaction gives back its stored doubtful pairs
-- (`doubtful_pairs`, gone with the row by ON DELETE CASCADE) beside its parts and «Не дубль» / «Не пара» pairs: the copy
-- kept for the toast's window keeps them too, and the restore puts back the ones whose other transaction is still there.
-- Expand only: a new column with a default. Earlier code neither writes nor reads it (a copy it keeps has `[]`, and
-- its restore leaves the pairs out, as before), so «old code + new schema» is unchanged.
ALTER TABLE deleted_transactions
  ADD COLUMN doubtful_pairs jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(doubtful_pairs) = 'array');
