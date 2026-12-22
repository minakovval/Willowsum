-- IMP-01@import FR 3, FR 17: books with macros (values only) and OpenDocument spreadsheets. The check is only widened,
-- so the previous code keeps working over this schema.
ALTER TABLE files DROP CONSTRAINT files_format_check;
ALTER TABLE files ADD CONSTRAINT files_format_check
  CHECK (format IN ('csv', 'tsv', 'xlsx', 'xls', 'xlsm', 'ods', 'odsm'));
