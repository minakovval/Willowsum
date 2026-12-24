/**
 * The signs that may close a field without a person (ENG-12@engine FR 16): only one with 0 errors in at least 60 format
 * families. Necessary, not sufficient: a new kind of proof for a date, amount, sign or currency also needs a change of
 * the requirements.
 */
export interface Sign {
  readonly id: string;
  /** It closes a field; false — it only puts a variant first. */
  readonly closes: boolean;
  readonly families: number;
  readonly errors: number;
}

export const MIN_FAMILIES = 60;

/** Empty until a change adds a proof. */
export const SIGNS: readonly Sign[] = [];

export const signProblems = (signs: readonly Sign[]): string[] =>
  signs
    .filter((s) => s.closes && (s.families < MIN_FAMILIES || s.errors > 0))
    .map((s) => `${s.id}: closes a field with ${s.errors} errors in ${s.families} families (FR 16)`);
