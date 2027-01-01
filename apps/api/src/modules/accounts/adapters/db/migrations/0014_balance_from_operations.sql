-- IMP-08@main-flows FR 8: a currency of an account the import made is not asked for its balance: it is the file's own,
-- else the sum of its operations, so it counts as given also with no opening event. Accounts made before stay as they
-- were (false). Old code ignores the column (ARC-03 FR 4).
ALTER TABLE subaccounts ADD COLUMN balance_from_operations boolean NOT NULL DEFAULT false;
