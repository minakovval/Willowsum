-- IMP-01@import FR 24, FR 25: the counterparty's IBAN and code of an imported transaction.
--
-- `counterparty_identifiers`: one row for a transaction whose file gave either. The IBAN and a person's code are sealed
-- with the space's key (`ws1.…`); `*_tail` — the last 4 characters, all that is ever shown (null with a sealed code: it is
-- shorter than 8 characters, none is shown); `code_public` — the ЄДРПОУ of a legal entity, in full. `*_hash` — HMAC-SHA-256
-- under the space's own secret, by which two are compared without opening them. A table of its own: no list, export or
-- copy of `transactions` carries the values. Gone with the transaction (ON DELETE CASCADE), on the rollback of its batch
-- (deleted by the rollback) and with the space.
-- `counterparty_hash_secrets`: the space's secret for the hashes, random, sealed with the space's key.
--
-- Expand only: two new tables; earlier code never reads or writes them, so «old code + new schema» is unchanged. Row-level
-- security on household_id is added by the migration runner (ARC-03 FR 2).
CREATE TABLE counterparty_identifiers (
  household_id uuid NOT NULL,
  transaction_id uuid NOT NULL,
  iban_sealed text CHECK (iban_sealed LIKE 'ws1.%'),
  iban_tail text CHECK (length(iban_tail) = 4),
  iban_hash bytea CHECK (length(iban_hash) = 32),
  code_sealed text CHECK (code_sealed LIKE 'ws1.%'),
  code_public text CHECK (code_public ~ '^[0-9]{8}$'),
  code_tail text CHECK (length(code_tail) = 4),
  code_hash bytea CHECK (length(code_hash) = 32),
  PRIMARY KEY (household_id, transaction_id),
  CHECK (iban_hash IS NOT NULL OR code_hash IS NOT NULL),
  CHECK ((iban_sealed IS NULL) = (iban_hash IS NULL) AND (iban_tail IS NULL) = (iban_hash IS NULL)),
  CHECK (num_nonnulls(code_sealed, code_public) = CASE WHEN code_hash IS NULL THEN 0 ELSE 1 END),
  CHECK (code_tail IS NULL OR code_sealed IS NOT NULL),
  FOREIGN KEY (household_id, transaction_id) REFERENCES transactions (household_id, id) ON DELETE CASCADE
    DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX counterparty_identifiers_by_iban ON counterparty_identifiers (household_id, iban_hash)
  WHERE iban_hash IS NOT NULL;
CREATE INDEX counterparty_identifiers_by_code ON counterparty_identifiers (household_id, code_hash)
  WHERE code_hash IS NOT NULL;

CREATE TABLE counterparty_hash_secrets (
  household_id uuid PRIMARY KEY,
  secret_sealed text NOT NULL CHECK (secret_sealed LIKE 'ws1.%')
);
