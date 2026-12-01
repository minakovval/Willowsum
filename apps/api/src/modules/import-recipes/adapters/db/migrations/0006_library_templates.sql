-- The library of the product team's bank templates (IMP-10@PoC FR 1, FR 3, FR 4, FR 5, FR 7; wave 2 row 54). A library
-- template is platform reference data, the same for every space: it has no household_id (schema-exemptions.json) and no
-- route writes it. Template files in the repository are loaded by `scripts/load-import-library.ts` at deploy, and only
-- by it. A user's template (`recipes`) never reaches this table and this table never reaches a space's.
-- One row per key and version (`state`: draft → published → replaced; a published version is replaced when the next one
-- is published). `withdrawn` stops the matching (FR 5); batches that applied the version keep it. `content_hash` is the
-- SHA-256 of the file's canonical content: the same version with other content is refused by the loader, so a version
-- never changes after it is loaded. Auto-apply is the template file's own flag (wave 2 row 55: on for the four family banks); the loader writes it, no route does.
-- Expand only: a new table, so the previous code is not affected (ARC-03 FR 4).
CREATE TABLE library_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key text NOT NULL CHECK (key ~ '^[a-z0-9_.-]{3,64}$'),
  version integer NOT NULL CHECK (version >= 1),
  state text NOT NULL CHECK (state IN ('draft', 'published', 'replaced')),
  withdrawn boolean NOT NULL DEFAULT false,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120 AND name !~ '[\x01-\x1f\x7f-\x9f  ]'),
  institution text NOT NULL CHECK (char_length(institution) BETWEEN 1 AND 120 AND institution !~ '[\x01-\x1f\x7f-\x9f  ]'),
  country text NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  schema_version integer NOT NULL CHECK (schema_version >= 1),
  recipe jsonb NOT NULL CHECK (jsonb_typeof(recipe) = 'object' AND octet_length(recipe::text) <= 65536),
  CONSTRAINT library_templates_no_account_value CHECK (NOT (recipe #> '{account}' ? 'value')),
  fingerprint text NOT NULL CHECK (fingerprint ~ '^fp1:[0-9a-f]{64}$'),
  valid_from date NOT NULL,
  valid_to date,
  CONSTRAINT library_templates_range CHECK (valid_to IS NULL OR valid_to >= valid_from),
  auto_apply boolean NOT NULL DEFAULT false,
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 500 AND note !~ '[\x01-\x1f\x7f-\x9f  ]'),
  content_hash text NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  loaded_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT library_templates_key_version UNIQUE (key, version),
  CONSTRAINT library_templates_withdrawn_published CHECK (NOT withdrawn OR state <> 'draft')
);
-- At most one current (published) version of a key.
CREATE UNIQUE INDEX library_templates_one_published ON library_templates (key) WHERE state = 'published';
-- FR 7: the published templates of one format, the highest version first.
CREATE INDEX library_templates_by_format ON library_templates (fingerprint, version DESC, key)
  WHERE state = 'published' AND NOT withdrawn;
