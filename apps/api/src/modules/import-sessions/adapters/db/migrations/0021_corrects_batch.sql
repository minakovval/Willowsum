-- A corrected error file is a correction of a batch (IMP-14@PoC v2 FR 4, FR 5): the built-in profile «Файл помилок»
-- recognises the file's header, and the file's parse keeps the id of the batch of the space the file says it corrects.
-- No foreign key: the original batch may be deleted by its own cleanup and the link is then only a stale id, never read
-- across spaces (the lookup that fills it is the space's own). Expand only: a nullable column the previous code never
-- reads or writes; a file parsed before it has none.
ALTER TABLE file_parses ADD COLUMN corrects_batch_id uuid;
