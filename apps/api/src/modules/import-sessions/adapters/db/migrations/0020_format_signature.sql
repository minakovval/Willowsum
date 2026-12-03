-- «Зберегти як шаблон» matches the next file of the format (IMP-09@PoC FR 8, AC5): the signature of the file's format
-- as its parse found it (file-parsers' `FormatSignature`: the normalised header, the number of columns and the keys of
-- the preamble — no value of the file), so the parse view gives it to the rule editor and the template saved from it
-- carries the fingerprint the next file's parse looks for. Expand only: a nullable column the previous code never reads
-- or writes; a file parsed before it has none.
ALTER TABLE file_parses
  ADD COLUMN format_signature jsonb CHECK (
    format_signature IS NULL OR (jsonb_typeof(format_signature) = 'object' AND octet_length(format_signature::text) <= 131072)
  );
