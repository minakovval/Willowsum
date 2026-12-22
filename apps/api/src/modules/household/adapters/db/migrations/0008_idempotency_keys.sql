-- Idempotency keys of the module's create route POST /v1/spaces (ACC-08@accounts FR 4). The table below is the
-- platform's, verbatim (ARC-07 FR 4); the constraint after it lets the keys go with their space (ADR-0013).
-- Idempotency keys of a module's create routes (ARC-07 FR 4; apps/api/src/platform/http/idempotency.ts).
-- A module with create routes adds this table to its schema in a migration, verbatim. The runner adds the
-- household row policy; the stored response is visible only inside the household that sent the request.
CREATE TABLE idempotency_keys (
  household_id uuid NOT NULL,
  key text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 128),
  request_hash text NOT NULL CHECK (char_length(request_hash) = 64),
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'done')),
  response_status integer,
  response_body text,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (household_id, key)
);

ALTER TABLE idempotency_keys
  ADD CONSTRAINT idempotency_keys_space FOREIGN KEY (household_id) REFERENCES households (household_id) ON DELETE CASCADE;
