-- ws:contract 0007_file_parses.sql the check only widens (32 MiB to 256 MiB); every sealed parse the previous code writes (at most 32 MiB) still passes
-- The parsed rows of a statement file are sealed up to 256 MiB (IMP-19@main-flows FR 2: a file of 100 000 rows and
-- 100 MiB; the measured rows of such a file are up to 131 MiB as JSON). Expand only: the constraint is widened, so the
-- previous code (which writes at most 32 MiB) keeps working. `history_files.parse_sealed` keeps its 32 MiB.
ALTER TABLE file_parses DROP CONSTRAINT file_parses_rows_sealed_check;
ALTER TABLE file_parses ADD CONSTRAINT file_parses_rows_sealed_check CHECK (octet_length(rows_sealed) <= 268435456);
