-- Account memory (ENG-09@engine FR 1, FR 5, FR 8; release «engine»): what was confirmed about the statements of one
-- account, per table structure. A format is «Формат N» of its account; each confirmation that changes it is a new
-- version (the last 20 kept, at most 20 formats an account: the module prunes). The content of a version (column names
-- and state words come from the file) is only sealed with the space's key, as `account_value_sealed` is, under its own
-- purpose `account-format:<format>-<version>`; open are hashes of the structure, ids, the ordinal, the version, times, the author and the source
-- (the batch file's id). Row-level security on household_id is added by the migration runner (ARC-03 FR 2). Expand
-- only: new tables, so the previous code is not affected (ARC-03 FR 4).
CREATE TABLE account_formats (
  household_id uuid NOT NULL,
  id uuid NOT NULL,
  account_id uuid NOT NULL,
  number integer NOT NULL CHECK (number >= 1),
  version integer NOT NULL CHECK (version >= 1),
  confirmed_at timestamptz NOT NULL,
  -- The last sources confirmed, so that a repeated «apply» adds nothing.
  confirmed_sources uuid[] NOT NULL CHECK (cardinality(confirmed_sources) <= 100),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, id),
  CONSTRAINT account_formats_number UNIQUE (household_id, account_id, number)
);

CREATE TABLE account_format_versions (
  household_id uuid NOT NULL,
  format_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  -- At most 256 KiB of content and the seal's header.
  content_sealed bytea NOT NULL CHECK (octet_length(content_sealed) BETWEEN 1 AND 263168),
  -- SHA-256 of the column names and of the names with their looks, salted with the space and account: a search opens
  -- only the versions that can match.
  names_key text NOT NULL CHECK (names_key ~ '^[0-9a-f]{64}$'),
  look_key text NOT NULL CHECK (look_key ~ '^[0-9a-f]{64}$'),
  source uuid NOT NULL,
  saved_by uuid NOT NULL,
  saved_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, format_id, version),
  FOREIGN KEY (household_id, format_id) REFERENCES account_formats (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
