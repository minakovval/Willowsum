-- The marks of a running «clear all data» (ACC-08@accounts FR 10): opaque ids and a time, no data of a space.

-- A space a «clear all data» (or the operator's erasure) is about to erase: no new space for that account meanwhile,
-- and, once the run has started (`started_at`), no new member. The mark goes with the space's record.
CREATE TABLE erasing_spaces (
  space_id uuid PRIMARY KEY REFERENCES households (household_id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  started_at timestamptz
);
CREATE INDEX erasing_spaces_account ON erasing_spaces (account_id);

CREATE FUNCTION refuse_join_of_erasing_space() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('household:space-members'), hashtext(NEW.space_id::text));
  IF EXISTS (SELECT 1 FROM household.erasing_spaces WHERE space_id = NEW.space_id AND started_at IS NOT NULL) THEN
    RAISE EXCEPTION 'the space is being erased';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER account_spaces_not_erasing BEFORE INSERT ON account_spaces
  FOR EACH ROW EXECUTE FUNCTION refuse_join_of_erasing_space();
