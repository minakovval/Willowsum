-- The format signature a template was made for (IMP-07@PoC FR 4, FR 8): the fingerprint is only a hash, so a file whose
-- format changed (a column added) could not be told «similar» without the signature it was hashed from. It holds the
-- normalised header, the column count and the preamble labels (no values of a file: file-parsers' `FormatSignature`);
-- the fingerprint is always the hash of it when both are set (the module checks it). Expand only: nullable, so the
-- previous code still inserts and reads templates (ARC-03 FR 4).
ALTER TABLE recipes ADD COLUMN format_signature jsonb;
ALTER TABLE recipe_versions ADD COLUMN format_signature jsonb;
