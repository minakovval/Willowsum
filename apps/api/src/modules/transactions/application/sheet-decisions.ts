import type { Money } from "@willowsum/domain-kernel";
import type { SplitInput } from "../domain/index.ts";
import { removeSplit, setSplit, type SplitDeps } from "./splits.ts";
import { transactionAuditValues, type TransactionHandOff } from "./hand-off.ts";
import {
  changeRow,
  setHidden,
  updateTransaction,
  type Caller,
  type TransactionResult,
  type TransactionsDeps,
  type TransactionsTx,
} from "./transactions.ts";

/**
 * IMP-04@main-flows FR 4, AC6–AC9 (the apply half of the re-import of a table, IMP-18@main-flows FR 3): the person's
 * decisions on the comparison, written in one transaction.
 *
 * - «Прибрати» (a row the table no longer has): the imported transaction is hidden as an imported one — its journal
 *   entry stays (FIN-03 FR 16–18); without a decision nothing disappears (AC9);
 * - «Взяти» a changed row: «З таблиці» writes the table's date, amount or description as the person's own edit would
 *   (the journal event is corrected); the table's split (`split`: the parts, or null — whole) is saved as the person's
 *   own split would be (#1702); its category (`categoryId`) goes to module categorization as the category «з файлу»
 *   (the event `transactions.created` with `fileCategoryId`, in this transaction's outbox), so a category the person set
 *   by hand stays (BUD-14 «Захист ручних змін»); «Як є» and «З банку» leave the values. Whatever the choice, the row takes the
 *   new fingerprint, so the next re-import does not show the same change again (AC7).
 *
 * The space's lock of fingerprints is taken first (a «Взяти» checks the new fingerprint is free and writes it). The rows are locked in the order of their ids, the space's lock of duplicates first (as hiding takes it), so two
 * applies of one comparison, or one with a rollback, never wait for each other in a circle.
 */
export type SheetDecision =
  | { readonly kind: "remove"; readonly transactionId: string }
  | {
      readonly kind: "take";
      readonly transactionId: string;
      /** The fingerprint of the row in the new table. */
      readonly fingerprint: string;
      readonly take: "sheet" | "as-is" | "bank";
      /** Only for «З таблиці»: the table's value of the field that differs. */
      readonly date?: string | undefined;
      readonly amount?: Money | undefined;
      readonly description?: string | null | undefined;
      /** Only for «З таблиці»: the table's category (of the space, checked by the caller) — #1702. */
      readonly categoryId?: string | undefined;
      /** Only for «З таблиці»: the table's split, null — the table's row is whole; with its categories' kinds — #1702. */
      readonly split?:
        | { readonly input: SplitInput; readonly kinds: ReadonlyMap<string, "expense" | "income"> }
        | null
        | undefined;
    };

export type SheetDecisionResult =
  | { readonly kind: "ok"; readonly handOffs: readonly TransactionHandOff[]; readonly applied: number }
  | {
      readonly kind: "refused";
      readonly index: number;
      readonly result: Exclude<TransactionResult, { kind: "ok" }>;
    };

/** A decision that is no decision of this space's table rows: not imported from a table, or the fingerprint is another row's. */
const INVALID = (field = "fingerprint"): Exclude<TransactionResult, { kind: "ok" }> => ({
  kind: "invalid",
  issues: [{ field, issue: "invalid" }],
});

export async function applySheetDecisions(
  deps: TransactionsDeps,
  tx: TransactionsTx,
  caller: Caller,
  decisions: readonly SheetDecision[],
  inPair?: (householdId: string, ids: readonly string[]) => Promise<ReadonlySet<string>>,
  splitDeps?: SplitDeps,
): Promise<SheetDecisionResult> {
  const householdId = caller.householdId;
  const seen = new Set<string>();
  for (const [index, d] of decisions.entries()) {
    const id = d.transactionId.toLowerCase();
    if (seen.has(id))
      return {
        kind: "refused",
        index,
        result: { kind: "invalid", issues: [{ field: "transactionId", issue: "invalid" }] },
      };
    seen.add(id);
  }
  // A fingerprint is checked (`fingerprintHeld`) and written under the space's lock of fingerprints, taken before any
  // row's lock: two applies at once that take the same fingerprint for two rows wait for each other, and the second
  // sees the first's write and is refused. A partial unique index would not do: the two sides of a merged pair hold
  // the same fingerprint by design, and rows written before it may already share one.
  if (decisions.some((d) => d.kind === "take")) await tx.lockFingerprints(householdId);
  // Hiding takes the space's lock of duplicates before any row's; one request takes it once, first.
  if (decisions.some((d) => d.kind === "remove")) await tx.lockDuplicates(householdId);
  const order = decisions
    .map((d, index) => ({ d, index }))
    .sort((a, b) => a.d.transactionId.toLowerCase().localeCompare(b.d.transactionId.toLowerCase()));
  const handOffs: TransactionHandOff[] = [];
  let applied = 0;
  for (const { d, index } of order) {
    const refused = (result: TransactionResult) =>
      ({ kind: "refused", index, result }) as SheetDecisionResult;
    const current = await tx.lock(householdId, d.transactionId);
    if (!current) return refused({ kind: "not-found" });
    // Only a row the table stands for: imported, with a fingerprint; a manual or a bank-only row is never touched here.
    if (current.source !== "imported" || current.sheetFingerprint == null)
      return refused(INVALID("transactionId"));
    if (d.kind === "remove") {
      const result = await setHidden(deps, tx, caller, d.transactionId, true, inPair);
      if (result.kind !== "ok") return refused(result);
      if (result.handOff) handOffs.push(result.handOff);
      applied += 1;
      continue;
    }
    if (
      d.fingerprint !== current.sheetFingerprint &&
      (await tx.fingerprintHeld(householdId, d.fingerprint, current.id))
    )
      return refused(INVALID());
    if (d.take === "sheet") {
      const change = {
        ...(d.date !== undefined ? { date: d.date } : {}),
        ...(d.amount !== undefined
          ? { amount: { amount: d.amount.toDecimalString(), currency: d.amount.currency } }
          : {}),
        ...(d.description !== undefined ? { description: d.description } : {}),
      };
      if (Object.keys(change).length > 0) {
        const result = await updateTransaction(deps, tx, caller, d.transactionId, change as never);
        if (result.kind !== "ok") return refused(result);
        if (result.handOff) handOffs.push(result.handOff, ...(result.shown ?? []));
      }
    }
    // #1702: the table's split, as the person's own «Розділити» / «Об'єднати назад» would write it.
    if (d.take === "sheet" && d.split !== undefined) {
      if (!splitDeps) return refused({ kind: "invalid", issues: [{ field: "split", issue: "invalid" }] });
      const result =
        d.split === null
          ? await removeSplit(deps, tx, caller, d.transactionId)
          : await setSplit(splitDeps, tx, caller, d.transactionId, d.split.input, d.split.kinds);
      if (result.kind !== "ok") return refused(result);
      if (result.handOff) handOffs.push(result.handOff);
    }
    // #1702: the table's category goes to categorization with the same event a new row's file category does.
    if (d.take === "sheet" && d.categoryId !== undefined)
      await tx.publishCreated(householdId, d.transactionId, d.categoryId);
    // The fingerprint always follows «Застосувати» (FR 4): the table's row now stands for this transaction.
    const result = await changeRow(deps, tx, caller, d.transactionId, "update", (row) =>
      row.sheetFingerprint === d.fingerprint ? null : { ...row, sheetFingerprint: d.fingerprint },
    );
    if (result.kind !== "ok") return refused(result);
    if (result.handOff) handOffs.push(result.handOff);
    // FIN-03@main-flows FR 4, IMP-04@main-flows FR 6: a table's twin merged into this row stands for the same table row —
    // it takes the new fingerprint too, so the row keeps its statement source and «Роз'єднати» or the cancel of the
    // twin's batch still finds the twin (the same fingerprint) and gives the table's values back.
    if (current.sheetFingerprint !== d.fingerprint)
      for (const twinId of await tx.duplicatesOf(householdId, current.id)) {
        const twin = await tx.lock(householdId, twinId);
        if (
          !twin ||
          twin.mergedInto?.toLowerCase() !== current.id.toLowerCase() ||
          twin.source !== "imported" ||
          twin.sheetFingerprint !== current.sheetFingerprint
        )
          continue;
        const moved = await tx.update(householdId, {
          ...twin,
          sheetFingerprint: d.fingerprint,
          version: twin.version + 1,
        });
        const h: TransactionHandOff = {
          transactionId: moved.id,
          actorAccountId: caller.accountId,
          action: "update",
          version: moved.version,
          audit: transactionAuditValues("update", twin, moved),
        };
        await tx.enqueueHandOff(householdId, h);
        handOffs.push(h);
      }
    applied += 1;
  }
  return { kind: "ok", handOffs, applied };
}
