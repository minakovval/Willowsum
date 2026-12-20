-- The pre-computed value of a snapshot (ARC-10@accounts FR 2; C11 part 2b), kept in the row of its state so that the
-- value and the state change in one conditional UPDATE: a state erased with its space takes the value with it, and a
-- recomputation that lost the race to a change never overwrites the newer row. Additive and nullable: the code of the
-- previous version neither reads nor writes it.
ALTER TABLE snapshot_states ADD COLUMN value jsonb;
