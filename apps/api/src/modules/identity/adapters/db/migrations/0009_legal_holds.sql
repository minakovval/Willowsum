-- Legal hold on an account (NFR-12@accounts FR 6): placed and lifted only by the operator's script
-- (scripts/legal-hold.ts, as this schema's owner); the module's role can only read it.
CREATE TABLE account_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  reason_ref text NOT NULL CHECK (reason_ref ~ '^[A-Za-z0-9._/#-]{1,100}$'),
  placed_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz
);
CREATE UNIQUE INDEX account_holds_active ON account_holds (account_id) WHERE lifted_at IS NULL;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON account_holds FROM ws_mod_identity;

-- Every path, also the daily deletion of an older release: a held account is skipped, not deleted and not an error.
CREATE FUNCTION keep_held_account() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM identity.account_holds WHERE account_id = OLD.id AND lifted_at IS NULL) THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER accounts_held BEFORE DELETE ON accounts FOR EACH ROW EXECUTE FUNCTION keep_held_account();
