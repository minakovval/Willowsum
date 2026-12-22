-- Legal hold on a space or an account (NFR-12@accounts FR 6).
-- A hold is placed and lifted only by the operator's script (scripts/legal-hold.ts, as this schema's owner): the module's
-- role can only read it. Opaque ids, a reason reference and times; the table holds no data of a space.
CREATE TABLE legal_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_kind text NOT NULL CHECK (subject_kind IN ('space', 'account')),
  subject_id uuid NOT NULL,
  reason_ref text NOT NULL CHECK (reason_ref ~ '^[A-Za-z0-9._/#-]{1,100}$'),
  placed_at timestamptz NOT NULL DEFAULT now(),
  lifted_at timestamptz
);
CREATE UNIQUE INDEX legal_holds_active ON legal_holds (subject_kind, subject_id) WHERE lifted_at IS NULL;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON legal_holds FROM ws_mod_household;

-- The last line for every path, also one of an older release: a held space is not deleted. The locks are the ones the
-- script and the erasure take (the account's first, then the space's), so a hold being placed is waited for.
CREATE FUNCTION keep_held_space() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  gone uuid;
  member uuid;
BEGIN
  IF TG_TABLE_NAME = 'account_spaces' THEN
    gone := OLD.space_id;
  ELSE
    gone := OLD.household_id;
  END IF;
  FOR member IN SELECT account_id FROM household.account_spaces WHERE space_id = gone ORDER BY account_id LOOP
    PERFORM pg_advisory_xact_lock(hashtext('household:first-space'), hashtext(member::text));
  END LOOP;
  PERFORM pg_advisory_xact_lock(hashtext('household:space-members'), hashtext(gone::text));
  IF EXISTS (
    SELECT 1 FROM household.legal_holds h
     WHERE h.lifted_at IS NULL
       AND ((h.subject_kind = 'space' AND h.subject_id = gone)
         OR (h.subject_kind = 'account' AND h.subject_id IN
              (SELECT account_id FROM household.account_spaces WHERE space_id = gone)))
  ) THEN
    RAISE EXCEPTION 'legal hold: the space is not deleted';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER account_spaces_held BEFORE DELETE ON account_spaces FOR EACH ROW EXECUTE FUNCTION keep_held_space();
CREATE TRIGGER households_held BEFORE DELETE ON households FOR EACH ROW EXECUTE FUNCTION keep_held_space();
CREATE TRIGGER space_keys_held BEFORE DELETE ON space_keys FOR EACH ROW EXECUTE FUNCTION keep_held_space();
