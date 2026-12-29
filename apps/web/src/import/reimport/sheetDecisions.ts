import type { ApiClient } from "@willowsum/api-contract";
import type { Outcome } from "../../auth/api.ts";
import { bounded } from "../useReviewStep.ts";
import { applyDecisions, loadTableComparison, sheetRowsOf } from "./reimportApi.ts";
import { decisionsOf, defaultChoices, shownRows, type Choice } from "./reimportModel.ts";

/**
 * IMP-04@main-flows FR 3, FR 4 (#1761 part 2): what the person chose for the changed and the vanished rows of a
 * re-imported table on «Перевірка» («Взяти», «Лишити» / «Прибрати»), kept until «Застосувати» — in memory on purpose,
 * like the apply's intent (`applyIntent.ts`): a reload leaves the defaults.
 */
const picks = new Map<string, Map<string, ReadonlyMap<string, Choice>>>();

export const holdPicks = (batchId: string, fileId: string, chosen: ReadonlyMap<string, Choice>): void => {
  const files = picks.get(batchId) ?? new Map<string, ReadonlyMap<string, Choice>>();
  files.set(fileId, chosen);
  picks.set(batchId, files);
};

export const picksOf = (batchId: string, fileId: string): ReadonlyMap<string, Choice> =>
  picks.get(batchId)?.get(fileId) ?? new Map();

/** ENG-08@engine FR 16: a file to be read again; what was picked on its old reading is not laid over the new one. */
export const dropPicks = (batchId: string, fileIds: Iterable<string>): void => {
  for (const id of fileIds) picks.get(batchId)?.delete(id);
};

/** The server's ceiling of one request of decisions. */
export const DECISIONS_CHUNK = 500;

/**
 * Before the batch's apply: each table file of the batch is compared again (the server's answer, never a stale one) and
 * the decisions of its changed rows (every one: the fingerprint is renewed whatever is chosen) and of the vanished rows
 * to remove are sent — the person's picks over the defaults. The apply then writes only the new rows. Nothing to send —
 * nothing is called but the comparisons. A failure stops before the apply; a retry compares again, so a decision written
 * before is not sent twice (the row is «Без змін» by then).
 */
export async function sendSheetDecisions(
  api: ApiClient,
  batchId: string,
  /** The batch's accepted files (a rejected one has no rows). */
  fileIds: readonly string[],
  /** Asked once, when there is something to send and before any of it is; `false` stops with nothing written. */
  mayWrite: () => Promise<boolean> = () => Promise.resolve(true),
): Promise<Outcome<{ applied: number }>> {
  let applied = 0;
  let asked = false;
  for (const fileId of fileIds) {
    const c = await bounded(loadTableComparison(api, batchId, fileId));
    if (!c.ok) return c;
    if (!c.data.reimport) continue;
    const shown = shownRows(c.data, sheetRowsOf(c.data));
    const choices = new Map(defaultChoices(shown));
    for (const [id, choice] of picksOf(batchId, fileId)) if (choices.has(id)) choices.set(id, choice);
    const decisions = decisionsOf(shown, choices);
    if (decisions.length > 0 && !asked) {
      // Nothing was written: the picks stay for the retry.
      if (!(await mayWrite())) return { ok: true, data: { applied } };
      asked = true;
    }
    for (let i = 0; i < decisions.length; i += DECISIONS_CHUNK) {
      const o = await bounded(applyDecisions(api, decisions.slice(i, i + DECISIONS_CHUNK)));
      if (!o.ok) return o;
      applied += o.data.applied;
    }
  }
  picks.delete(batchId);
  return { ok: true, data: { applied } };
}
