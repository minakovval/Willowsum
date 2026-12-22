-- ws:contract 0001_files.sql the kind and format rules only widen; every value the previous code can store still passes
-- BUD-13@import FR 4: the files attached to a transaction are stored beside statements, of a kind of their own, as
-- JPG, PNG, HEIC or PDF. Both checks only widen (every value the previous code can store still passes), so the previous
-- code keeps working over this schema. The formats of IMP-01@import (XLSM, ODS, ODSM) are listed too, so this list
-- never narrows the one a neighbouring migration of this module sets.
ALTER TABLE files DROP CONSTRAINT files_kind_check;
ALTER TABLE files ADD CONSTRAINT files_kind_check CHECK (kind IN ('statement', 'history-file', 'attachment'));
ALTER TABLE files DROP CONSTRAINT files_format_check;
ALTER TABLE files ADD CONSTRAINT files_format_check
  CHECK (format IN ('csv', 'tsv', 'xlsx', 'xls', 'xlsm', 'ods', 'odsm', 'jpg', 'png', 'heic', 'pdf'));
