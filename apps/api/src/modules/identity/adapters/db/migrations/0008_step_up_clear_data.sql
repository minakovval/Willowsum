-- ws:contract 0006_profile_step_up.sql the check only widens (it also allows «clear-data»); every action the previous code writes («password-change») still passes
-- Step-up for «clear all data» (NFR-12 / ACC-07; owner decision 2026-12-05: the typed word and the password not older
-- than 5 minutes). The confirmation names its action; `clear-data` joins `password-change`.
ALTER TABLE step_up_confirmations DROP CONSTRAINT step_up_confirmations_action_check;
ALTER TABLE step_up_confirmations
  ADD CONSTRAINT step_up_confirmations_action_check CHECK (action IN ('password-change', 'clear-data'));
