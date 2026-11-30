-- IMP-16@PoC FR 7, AC3: a row of a file the same account's applied batch already brought in («уже імпортовано», IMP-04
-- FR 3) is skipped too, as a part of the whole file: there is no single transaction it duplicates (the batch is, and its
-- file row is the same). After that batch is rolled back the rows are written from the later batch's sealed parse, like
-- the rows skipped as duplicates (`import-sessions.restore-skipped`); a row whose original was kept by the rollback is a
-- duplicate of it under the write and settled there.
--
-- `of_transaction_id` is NULL for such a row; `of_batch_id` names the batch that had the file. Expand only: a column
-- loses its NOT NULL; the code of the previous release writes the column always and reads the table never.
ALTER TABLE skipped_rows ALTER COLUMN of_transaction_id DROP NOT NULL;
