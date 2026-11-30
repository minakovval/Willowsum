-- IMP-03@PoC FR 16, AC12: the pairing after an apply runs after the apply's write commits; its failure never undoes the
-- apply. `pairing_failed_at` — when the last pairing of this batch's apply failed (the step «Результат» offers «Шукати
-- пари знову»); null — it did not fail, or the search was run again for the batch and succeeded.
--
-- Expand only: a nullable column. The previous code never reads or writes it (its rows keep null: «did not fail»).
ALTER TABLE batch_applications ADD COLUMN pairing_failed_at timestamptz;
