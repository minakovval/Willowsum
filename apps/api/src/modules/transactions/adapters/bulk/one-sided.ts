import { z } from "zod";
import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import type {
  BulkActionHandler,
  BulkRecord,
  BulkTarget,
  PlannedChange,
} from "../../../bulk-actions/index.ts";
import { anyClosed, applyHandOff, writeOneSided, type HandOffDeps } from "../../application/index.ts";
import { decidedOneSided, oneSidedIssues, ONE_SIDED_STATES } from "../../domain/index.ts";
import { transactionsTx } from "../db/store.ts";
import { transactionRows } from "../queue/hand-off.ts";

/**
 * IMP-03@PoC FR 33 (DAT-03@PoC FR 2): «Це переказ» and «Це не переказ» of the ticked rows of «Односторонні». A write
 * follows the rules of the single action (application/one-sided.ts: the row locked, its issues, a closed account, the
 * hand-off) and writes no audit entry of its own: the action's one group entry holds it. Every operation it writes is
 * remembered in `auto_join_blocks`, so after «Відмінити» the system joins no pair with it.
 */
export const ONE_SIDED_ENTITY = "one-sided-transfers";
export const MARK_TRANSFER_ACTION = "transactions.mark-transfer";
export const NOT_TRANSFER_ACTION = "transactions.not-a-transfer";

export function createOneSidedBulkActions(deps: {
  readonly db: ModuleDatabase;
  readonly handOff: HandOffDeps;
  /** The release flag of transfers (`transactions.transfers`) for the space. */
  readonly enabled: (householdId: string) => Promise<boolean>;
}): { readonly targets: readonly BulkTarget[]; readonly actions: readonly BulkActionHandler[] } {
  const { db } = deps;
  /** The rows of `ids` in the space, as stored. */
  const rowsOf = (householdId: string, ids: readonly string[]) =>
    db.inHousehold(householdId, async (q) => {
      const tx = transactionsTx(q);
      const rows = [];
      for (const id of ids) {
        const row = await tx.find(householdId, id);
        if (row) rows.push(row);
      }
      return rows;
    });
  const target: BulkTarget = {
    entity: ONE_SIDED_ENTITY,
    // The selection is the ticked rows: no filter is offered.
    select: () => Promise.resolve({ invalid: true }),
    async read(caller, ids) {
      if (caller.scoped) return new Map();
      const rows = await rowsOf(caller.householdId, ids);
      return new Map(
        rows.map((row): [string, BulkRecord] => [
          row.id,
          {
            id: row.id,
            version: row.version,
            values: {
              state: row.oneSided?.state ?? null,
              evidence: row.oneSided?.evidence.join(",") ?? null,
            },
          },
        ]),
      );
    },
    async write(caller, id, expectedVersion, values) {
      const { householdId } = caller;
      if (caller.scoped) return { kind: "unavailable" };
      const state = ONE_SIDED_STATES.find((s) => s === values["state"]);
      const next = state ? { state, evidence: values["evidence"]?.split(",").filter(Boolean) ?? [] } : null;
      const result = await db.inHousehold(householdId, async (q) => {
        const tx = transactionsTx(q);
        const current = await tx.lock(householdId, id);
        if (!current) return { kind: "unavailable" as const };
        if (current.version !== expectedVersion) return { kind: "conflict" as const };
        const [issue] = oneSidedIssues(current);
        if (issue) return { kind: "invalid" as const, issue: `transaction.${issue}` };
        if (await anyClosed(deps.handOff, tx, householdId, [current]))
          return { kind: "invalid" as const, issue: "account.closed" };
        // With the row's own change, under its lock: a join that waits for the row reads both.
        await q.query(
          `INSERT INTO auto_join_blocks (household_id, transaction_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [householdId, id],
        );
        const grouped = {
          ...tx,
          enqueueHandOff: ((household, handOff) =>
            tx.enqueueHandOff(household, { ...handOff, grouped: true })) satisfies typeof tx.enqueueHandOff,
        };
        const written = await writeOneSided(grouped, caller.actorId, householdId, current, next);
        return { kind: "changed" as const, version: written.row.version, handOff: written.handOff };
      });
      if (result.kind !== "changed") return result;
      try {
        await applyHandOff(
          deps.handOff,
          transactionRows((work) => db.inHousehold(householdId, work)),
          householdId,
          { ...result.handOff, grouped: true },
        );
      } catch (error) {
        // The job is queued: the worker finishes it (class only, never a value).
        logEvent("transactions.hand_off_deferred", "warn", {
          "ws.module": "transactions",
          "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
        });
      }
      return { kind: "changed", version: result.version };
    },
  };
  const decide = (name: string, isTransfer: boolean): BulkActionHandler => ({
    name,
    entity: ONE_SIDED_ENTITY,
    params: z.strictObject({}).optional(),
    enabled: (caller) => deps.enabled(caller.householdId),
    async plan(caller, records) {
      const rows = await rowsOf(
        caller.householdId,
        records.map((r) => r.id),
      );
      const issues = new Map(rows.map((row) => [row.id, oneSidedIssues(row)[0]]));
      return new Map(
        records.map((r): [string, PlannedChange] => {
          const issue = issues.get(r.id);
          if (issue) return [r.id, { kind: "invalid", issue: `transaction.${issue}` }];
          const next = decidedOneSided(null, isTransfer).state;
          if (r.values["state"] === next) return [r.id, { kind: "unchanged" }];
          return [r.id, { kind: "change", after: { state: next, evidence: r.values["evidence"] ?? null } }];
        }),
      );
    },
  });
  return {
    targets: [target],
    actions: [decide(MARK_TRANSFER_ACTION, true), decide(NOT_TRANSFER_ACTION, false)],
  };
}
