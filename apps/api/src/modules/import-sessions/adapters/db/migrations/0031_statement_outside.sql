-- IMP-17@engine FR 6, IMP-08@main-flows FR 8 (#2834): a statement whose printed closing balance leaves the file's
-- «в обробці» rows out. `outside` keeps what the balance step needs to sum them as the account has them at each use:
-- the printed figure (a decimal string), the row numbers of those rows in the file and the ids of the transactions the
-- account had already for some of them. NULL: `closing` is taken as it is. Never a file's content.
--
-- Expand only: a new nullable column; the previous code never reads or writes it.
ALTER TABLE statement_steps ADD COLUMN outside jsonb;
