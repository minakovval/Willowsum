/**
 * The engine's quality gate (IMP-06@PoC v2 «Бізнес-правила», AC15; the same thresholds as IMP-10 «регресійний прогін»):
 * the regression run of the reference set and the holdout sample ends in a verdict; any failed threshold fails the build.
 * Ratios are counts (`correct` of `ofCount`) compared by integer cross-multiplication, never floats.
 */
export const QUALITY_THRESHOLDS = {
  /** Silent critical errors (a wrong amount, date, sign or currency without a flag) on the reference set. */
  silentCritical: 0,
  /** Percent of statements of a known format whose balance chain reconciles. */
  reconciliationPercent: 97,
  /** Percent of the bank profiles read right on the holdout sample. */
  profilePercent: 93,
} as const;

export interface Ratio {
  readonly correct: number;
  readonly ofCount: number;
}

export interface QualityRun {
  readonly silentCritical: number;
  readonly reconciliation: Ratio;
  readonly profiles: Ratio;
}

export type QualityFailure =
  "silent-critical" | "reconciliation-below-floor" | "profiles-below-floor" | "profiles-regressed";

export interface QualityVerdict {
  readonly passed: boolean;
  readonly failures: readonly QualityFailure[];
}

function valid(r: Ratio): boolean {
  return (
    Number.isInteger(r.correct) &&
    Number.isInteger(r.ofCount) &&
    r.correct >= 0 &&
    r.ofCount > 0 &&
    r.correct <= r.ofCount
  );
}

/** `a` is below `percent` % (an empty or malformed ratio counts as below: nothing measured is not a pass). */
const belowPercent = (a: Ratio, percent: number): boolean =>
  !valid(a) || a.correct * 100 < percent * a.ofCount;

/** `a` is lower than `b` (a missing previous release has nothing to regress from only when `previous` is null). */
const lower = (a: Ratio, b: Ratio): boolean => a.correct * b.ofCount < b.correct * a.ofCount;

/**
 * The verdict of one run against the thresholds and the previous release's run (null — the first release: only the
 * floors apply). The profile precision must be at least 93 % and not lower than the previous release's.
 */
export function judgeQuality(run: QualityRun, previous: QualityRun | null): QualityVerdict {
  const failures: QualityFailure[] = [];
  if (
    !Number.isInteger(run.silentCritical) ||
    run.silentCritical > QUALITY_THRESHOLDS.silentCritical ||
    run.silentCritical < 0
  )
    failures.push("silent-critical");
  if (belowPercent(run.reconciliation, QUALITY_THRESHOLDS.reconciliationPercent))
    failures.push("reconciliation-below-floor");
  if (belowPercent(run.profiles, QUALITY_THRESHOLDS.profilePercent)) failures.push("profiles-below-floor");
  else if (previous !== null && valid(previous.profiles) && lower(run.profiles, previous.profiles))
    failures.push("profiles-regressed");
  return { passed: failures.length === 0, failures };
}
