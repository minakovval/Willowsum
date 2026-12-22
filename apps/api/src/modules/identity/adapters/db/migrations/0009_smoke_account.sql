-- CICD-05@cloud FR 4: marks the one synthetic account the release's smoke test signs in with. Only the command
-- `scripts/smoke-account.ts` sets it; sign-up never does, so an account a person made is never taken for it.
ALTER TABLE accounts ADD COLUMN release_check boolean NOT NULL DEFAULT false;
