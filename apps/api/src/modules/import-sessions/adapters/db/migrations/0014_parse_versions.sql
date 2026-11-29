-- IMP-01@PoC FR 9, AC6: what a file was parsed with, besides the engine's version (`engine_version`) and the recipe
-- (`used_recipe_id`): the recipe's version at the parse and the version of the engine's set of bank profiles. Expand
-- only: nullable columns the previous code never reads or writes; a file parsed before them has none.
ALTER TABLE file_parses
  ADD COLUMN used_recipe_version integer CHECK (used_recipe_version >= 1),
  ADD COLUMN profile_set_version text CHECK (char_length(profile_set_version) BETWEEN 1 AND 16);
