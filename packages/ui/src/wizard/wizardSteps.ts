/**
 * CMP-14@main-flows: the rules of a wizard page's step row that do not depend on a screen, as pure functions —
 * decisions that follow the subject («Повернення на ранній крок»), a step that may be absent («Крок, якого може
 * не бути») and the place of the finishing action.
 */

export interface ReconcileResult<K extends string, D> {
  /** One decision per current subject: kept, or the default for a new one. */
  decisions: Map<K, D>;
  /** Subjects that are gone: their decisions are discarded. */
  dropped: K[];
  /** Subjects that appeared: they got the default decision. */
  added: K[];
  /** The step has new subjects: it gets the «!» marker and the text «є нове» until it is opened. */
  hasNew: boolean;
}

/**
 * The decisions of a later step are bound to the subject (a category from a file, an account, a pair of records),
 * not to a position (CMP-14@main-flows «Повернення на ранній крок», П-4): kept for the subjects that remain,
 * dropped for the subjects that are gone, the default for the new ones. Nothing is written until the finishing action.
 */
export function reconcileDecisions<K extends string, D>(
  previous: ReadonlyMap<K, D>,
  subjects: readonly K[],
  makeDefault: (subject: K) => D,
): ReconcileResult<K, D> {
  const decisions = new Map<K, D>();
  const added: K[] = [];
  for (const subject of subjects) {
    if (previous.has(subject)) decisions.set(subject, previous.get(subject) as D);
    else {
      decisions.set(subject, makeDefault(subject));
      added.push(subject);
    }
  }
  const current = new Set<K>(subjects);
  const dropped = [...previous.keys()].filter((key) => !current.has(key));
  return { decisions, dropped, added, hasNew: added.length > 0 };
}

/** The finishing action is unavailable while a step with new subjects has not been opened (AC2). */
export function finishBlocked(steps: readonly { hasNew: boolean }[]): boolean {
  return steps.some((step) => step.hasNew);
}

/**
 * The row of the wizard page: every step, always the same (CMP-14@main-flows «Крок, якого може не бути»). A step that
 * has nothing to choose for these data stays in the row, marked `skipped`: it says it is not needed, and «Далі» and
 * «Назад» go past it.
 */
export function buildStepRow<T extends { exists: boolean }>(
  candidates: readonly T[],
): (T & { skipped: boolean })[] {
  return candidates.map((candidate) => ({ ...candidate, skipped: !candidate.exists }));
}

export interface StepRowDiff {
  added: string[];
  removed: string[];
  /** The row has the «!» marker (the rule of the return to an earlier step) when it changed. */
  changed: boolean;
}

/** The row after the user changed the answer the step depends on, against the row before it. */
export function diffStepRow(before: readonly string[], after: readonly string[]): StepRowDiff {
  const had = new Set(before);
  const has = new Set(after);
  const added = after.filter((id) => !had.has(id));
  const removed = before.filter((id) => !has.has(id));
  return { added, removed, changed: added.length > 0 || removed.length > 0 };
}

/**
 * The step whose primary action is the finishing action (for the import: apply): the last step of the row before the
 * result step that is not «passed without questions»; null when every step is skipped.
 */
export function finishActionStep(steps: readonly { id: string; skipped: boolean }[]): string | null {
  for (let i = steps.length - 1; i >= 0; i--) if (!steps[i]!.skipped) return steps[i]!.id;
  return null;
}
