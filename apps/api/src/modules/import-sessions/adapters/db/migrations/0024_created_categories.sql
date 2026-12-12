-- IMP-08@main-flows FR 9, FR 10, IMP-16@main-flows FR 3 (G3 part 3, wave 8 row 6): the categories a batch made.
--
-- `batch_created_categories`: one row for each category the apply of a batch made from a file's category column
-- («Створити категорію»), written before the category is (the id is derived from the batch, file and the label's key, so
-- a retried apply finds it). `group_made` — the batch also made the category's group (a new group the person named), so
-- «Скасувати імпорт» (G4) knows which groups are the batch's own. A row the category of which does not exist (the apply
-- stopped before it was made) is no category. It goes with its batch (ON DELETE CASCADE).
-- Expand only: a new table; earlier code never reads or writes it. Row-level security on household_id is added by the
-- migration runner (ARC-03 FR 2). The label itself is not kept (the key is a hash of it, NFR-01).
CREATE TABLE batch_created_categories (
  household_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  file_id uuid NOT NULL,
  -- The label's key: the first 32 hex characters of the SHA-256 of the folded label.
  category_key text NOT NULL CHECK (category_key ~ '^[0-9a-f]{32}$'),
  category_id uuid NOT NULL,
  group_id uuid NOT NULL,
  group_made boolean NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, batch_id, file_id, category_key),
  FOREIGN KEY (household_id, batch_id) REFERENCES batches (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX batch_created_categories_by_category ON batch_created_categories (household_id, category_id);
