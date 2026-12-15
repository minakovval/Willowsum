-- IMP-16@main-flows FR 3: an account the import made and «Скасувати імпорт» took away is closed (its journal stays) and
-- marked here; lists and the duplicate check skip it, so a new import can make the account again. Old code ignores
-- the column (ARC-03 FR 4).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS import_removed_at timestamptz;
