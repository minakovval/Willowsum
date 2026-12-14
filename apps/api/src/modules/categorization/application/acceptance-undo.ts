import { RUN_UNDO_MS, undoState } from "../domain/index.ts";
import { deleteAudit, type AuditHandOff, type RulesTx } from "./rules.ts";
import type { RunsTx } from "./runs.ts";

/**
 * «Відмінити» of an acceptance of rules «з історії» (BUD-21@main-flows FR 11, FR 12; migrations/0017): the acceptance
 * is recorded with the rules it wrote (and its run, when it applied them to existing transactions); within 7 days,
 * once, the undo takes those rules back and, with a run, gives its transactions their earlier categories — a
 * transaction changed after the run keeps its value (BUD-14 EC5, the run's own undo). Ids and counts only.
 */
export interface AcceptanceRow {
  readonly id: string;
  readonly derivationId: string;
  readonly actorAccountId: string;
  readonly ruleIds: readonly string[];
  readonly runId: string | null;
  readonly createdAt: number;
  readonly undoneAt: number | null;
}

export interface AcceptancesTx {
  insert(householdId: string, row: AcceptanceRow): Promise<void>;
  /** The acceptance of the space, locked until the transaction ends; null — none. */
  lock(householdId: string, id: string): Promise<AcceptanceRow | null>;
  markUndone(householdId: string, id: string, at: number): Promise<void>;
}

export type AcceptanceUndoResult =
  | {
      readonly kind: "ok";
      readonly derivationId: string;
      readonly runId: string | null;
      /** The rules of the acceptance that were still there and are gone now. */
      readonly rulesRemoved: number;
      readonly audit: readonly AuditHandOff[];
    }
  | { readonly kind: "not-found" }
  | { readonly kind: "expired" | "undone" | "running" };

/**
 * FR 11: under the space's rules lock — the acceptance within 7 days and not undone, its run (if any) ended; its rules
 * still in the space are deleted (the others keep their order) and the run's undo begins (the parts give the
 * categories back). `running`: the run of the acceptance has not ended — nothing is changed.
 */
export async function undoAcceptance(
  acceptances: AcceptancesTx,
  rulesTx: RulesTx,
  runsTx: RunsTx,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly acceptanceId: string;
    readonly now: number;
  },
): Promise<AcceptanceUndoResult> {
  const { householdId } = input;
  const acceptance = await acceptances.lock(householdId, input.acceptanceId);
  if (!acceptance) return { kind: "not-found" };
  if (acceptance.undoneAt !== null) return { kind: "undone" };
  if (input.now - acceptance.createdAt > RUN_UNDO_MS) return { kind: "expired" };
  let startRunUndo = false;
  if (acceptance.runId !== null) {
    const run = await runsTx.lockRun(householdId, acceptance.runId);
    if (run) {
      const state = undoState(run, input.now);
      if (state === "running") return { kind: "running" };
      // `undone`: the run was undone on its own; `expired` cannot be earlier than the acceptance's own end.
      startRunUndo = state === "available";
    }
  }
  // The rules lock before the run's undo, as every start of a run takes it (rules lock, then the running-runs index):
  // the other order deadlocks with a run started meanwhile.
  await rulesTx.lockRules(householdId);
  // The run's undo first: `startUndo` refuses while another run of the space is running, and then nothing may be
  // written (the route answers 409 RULE_RUN_RUNNING; the transaction would still commit earlier writes).
  if (startRunUndo && acceptance.runId !== null) {
    if (!(await runsTx.startUndo(householdId, acceptance.runId, input.actorAccountId)))
      return { kind: "running" };
    await runsTx.enqueuePart(householdId, acceptance.runId, "undoing", 0);
  }
  const rules = await rulesTx.rules(householdId);
  const mine = new Set(acceptance.ruleIds);
  const removed = rules.filter((r) => mine.has(r.id));
  const audit: AuditHandOff[] = [];
  for (const rule of removed) {
    await rulesTx.deleteRule(householdId, rule.id);
    const entry = deleteAudit(input.actorAccountId, rule);
    await rulesTx.enqueueAudit(householdId, entry);
    audit.push(entry);
  }
  if (removed.length > 0)
    await rulesTx.setOrder(
      householdId,
      rules.filter((r) => !mine.has(r.id)).map((r) => r.id),
    );
  await acceptances.markUndone(householdId, acceptance.id, input.now);
  const entry: AuditHandOff = {
    key: `categorization.history-undo:${acceptance.id}`,
    actorAccountId: input.actorAccountId,
    entity: "categorization.history-derivation",
    entityId: acceptance.derivationId,
    action: "update",
    changes: [{ field: "undone", before: null, after: String(removed.length), sensitive: false }],
  };
  await rulesTx.enqueueAudit(householdId, entry);
  return {
    kind: "ok",
    derivationId: acceptance.derivationId,
    runId: acceptance.runId,
    rulesRemoved: removed.length,
    audit: [...audit, entry],
  };
}
