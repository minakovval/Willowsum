-- IMP-01@import FR 1, AC13: a batch marked «обмежена» — it and its originals are seen only by those who see sensitive
-- documents (Owner, Admin).
--
-- Expand only: a new column with a default; earlier code never reads or writes it, and the batches it makes are not
-- restricted.
ALTER TABLE batches ADD COLUMN restricted boolean NOT NULL DEFAULT false;
