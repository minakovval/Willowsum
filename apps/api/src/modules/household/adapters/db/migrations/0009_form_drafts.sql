-- Server drafts of unsaved forms (ACC-04@accounts FR 3): one per space, account and form, sealed with the space's key
-- (ARC-06 FR 2), gone 7 days after the last save. Under the household policy like every customer-data table (the
-- migration runner enables and forces row-level security); deleted with its space. Expand only: a new table.
-- The name sorts after `households`: the synthetic generator loads a module's tables by name, parents first.
CREATE TABLE space_form_drafts (
  household_id uuid NOT NULL REFERENCES households (household_id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  -- A form of the module's allowlist, with the record's id when it edits one; never free text.
  form_key text NOT NULL CHECK (form_key ~ '^[a-z]+[.][a-z-]+(:[0-9a-f-]{36})?$' AND length(form_key) <= 80),
  -- AES-256-GCM of the payload's JSON (at most 100 KiB, NFR-15 FR 17) under the space's key: version, IV, tag, ciphertext.
  sealed_payload bytea NOT NULL CHECK (octet_length(sealed_payload) BETWEEN 29 AND 102429),
  saved_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > saved_at),
  PRIMARY KEY (household_id, account_id, form_key)
);
