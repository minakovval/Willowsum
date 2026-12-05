-- BUD-14@PoC FR 7, EC5 (#504, review of #1132): the intent of a record's «Відмінити», committed before its tags are
-- given back. `undo_intent`: the names of the transaction's tags when the undo intent was written (by a part of the undo
-- before the one that gives the tags back); null — no undo intent yet. Tags that are already the ones to give back
-- count as restored only when the undo intent still had the run's tags (an attempt whose part rolled back gave them
-- back); one that had them already (changed by hand before «Відмінити») — «не відновлено», as before #504.
--
-- Expand only: a nullable column. The previous code neither reads nor writes it, and its undos go on as before.
ALTER TABLE rule_run_items ADD COLUMN undo_intent text[];
