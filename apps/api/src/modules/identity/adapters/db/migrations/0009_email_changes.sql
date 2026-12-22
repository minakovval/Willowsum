-- Email change in the profile (ACC-05@accounts FR 4, 5; NFR-01@accounts FR 12). A new table only: the previous code
-- neither reads nor writes it. One row per request. It holds the old and the new address while the confirmation link
-- (24 h) or the cancel link sent to the old address (72 h) still works; the daily task deletes it after that
-- (ADR-0010). The links' tokens are stored only as SHA-256. `seq` orders the changes of an account: cancelling one
-- ends the cancel links of the later ones, never of the earlier ones. The old address of a confirmed change stays
-- reserved for its account while the cancel link works.
CREATE TABLE email_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY,
  account_id uuid NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
  old_email text NOT NULL,
  old_email_normalized text NOT NULL,
  new_email text NOT NULL,
  new_email_normalized text NOT NULL,
  confirm_token_digest bytea NOT NULL UNIQUE CHECK (octet_length(confirm_token_digest) = 32),
  confirm_expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  revoked_at timestamptz,
  cancel_token_digest bytea UNIQUE CHECK (octet_length(cancel_token_digest) = 32),
  cancel_expires_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL
);
CREATE INDEX email_changes_account ON email_changes (account_id, created_at);
CREATE INDEX email_changes_old_address ON email_changes (old_email_normalized);
