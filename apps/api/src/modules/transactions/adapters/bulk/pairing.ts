import { z } from "zod";
import type { ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { AuditLog } from "../../../audit/index.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import type {
  BulkActionHandler,
  BulkRecord,
  BulkTarget,
  PlannedChange,
} from "../../../bulk-actions/index.ts";
import {
  anyClosed,
  applyHandOff,
  dismissTransfer,
  markTransfer,
  unmarkTransfer,
  writeOneSided,
  type InTransactions,
  type TransactionHandOff,
  type TransactionsTx,
  type TransferDeps,
  type TransferResult,
} from "../../application/index.ts";
import { decidedOneSided, oneSidedIssues } from "../../domain/index.ts";
import { transactionAudit } from "../http/services.ts";
import { transactionsTx } from "../db/store.ts";
import { transactionRows } from "../queue/hand-off.ts";

/**
 * IMP-03@PoC FR 32, FR 33 (DAT-03@PoC FR 2): the parts of the bulk actions of «Пари» that change transactions — the
 * «односторонні» actions, and the transfer marks and dismissals behind the actions on proposals (module
 * transfer-matching). Every write follows the rules of the single action (rows locked, account state, journal
 * hand-off) and writes no audit entry of its own: the bulk action's one group entry holds the change (FR 11).
 */

export interface PairingCaller {
  readonly householdId: string;
  readonly accountId: string;
}

export interface TransferPairingFacts {
  readonly version: number;
  /** The row is the inflow of this outflow's transfer; null — of none. */
  readonly transferOutflowId: string | null;
  /** «Не пара»: the outflows this inflow was dismissed with. */
  readonly dismissedOutflowIds: readonly string[];
}

export interface TransferPairing {
  facts(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, TransferPairingFacts>>;
  /** False — refused: nothing changed. */
  join(caller: PairingCaller, outflowId: string, inflowId: string): Promise<boolean>;
  unjoin(caller: PairingCaller, inflowId: string): Promise<boolean>;
  dismiss(caller: PairingCaller, outflowId: string, inflowId: string): Promise<boolean>;
  /** The undo of «Не пара»: the pair is proposed again, and the system never joins it by itself (FR 26). */
  undismiss(householdId: string, outflowId: string, inflowId: string): Promise<void>;
}

type PairingDeps = TransferDeps;

function pairingDeps(ports: TransferPairingPorts): PairingDeps {
  return {
    accounts: ports.accounts,
    ledger: ports.ledger,
    audit: transactionAudit(ports.audit),
    newId: ports.newId,
    rates: ports.rates,
    ...(ports.inRefundPair ? { inRefundPair: ports.inRefundPair } : {}),
    // Not read by these actions: no date is typed, no status set, nothing hidden.
    today: () => Promise.reject(new Error("the pair actions read no date")),
    statesEnabled: () => Promise.resolve(false),
    duplicates: null,
  };
}

export interface TransferPairingPorts {
  readonly accounts: TransferDeps["accounts"];
  readonly ledger: TransferDeps["ledger"];
  readonly audit: Pick<AuditLog, "record">;
  readonly newId: () => string;
  readonly rates: TransferDeps["rates"];
  readonly inRefundPair?: TransferDeps["inRefundPair"];
}

/** The hand-off without the row's own audit entry, and the run that applies it right away. */
function runner(db: ModuleDatabase, deps: PairingDeps) {
  const inTransactions =
    (householdId: string): InTransactions =>
    (work) =>
      db.inHousehold(householdId, (q) => {
        const tx = transactionsTx(q);
        const grouped: TransactionsTx = {
          ...tx,
          enqueueHandOff: (id, handOff) => tx.enqueueHandOff(id, { ...handOff, grouped: true }),
        };
        return work(grouped);
      });
  const settle = async (householdId: string, handOffs: readonly TransactionHandOff[]) => {
    try {
      for (const h of handOffs)
        await applyHandOff(
          deps,
          transactionRows((work) => db.inHousehold(householdId, work)),
          householdId,
          { ...h, grouped: true },
        );
    } catch (error) {
      // The job is queued: the worker finishes it (class only, never a value).
      logEvent("transactions.hand_off_deferred", "warn", {
        "ws.module": "transactions",
        "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
      });
    }
  };
  return { inTransactions, settle };
}

export function createTransferPairing(db: ModuleDatabase, ports: TransferPairingPorts): TransferPairing {
  const deps = pairingDeps(ports);
  const { inTransactions, settle } = runner(db, deps);
  const done = async (householdId: string, result: TransferResult): Promise<boolean> => {
    if (result.kind !== "ok") return false;
    await settle(householdId, result.handOffs);
    return true;
  };
  return {
    facts: (householdId, ids) =>
      db.inHousehold(householdId, async (q) => {
        const { rows } = await q.query<{ inflow_id: string; outflow_id: string }>(
          `SELECT inflow_id::text, outflow_id::text FROM transfer_dismissals
            WHERE household_id = $1 AND inflow_id = ANY($2::uuid[])`,
          [householdId, [...ids]],
        );
        const tx = transactionsTx(q);
        const out = new Map<string, TransferPairingFacts>();
        for (const id of ids) {
          const row = await tx.find(householdId, id);
          if (!row) continue;
          out.set(row.id, {
            version: row.version,
            transferOutflowId: row.transfer?.inflowId === row.id ? row.transfer.outflowId : null,
            dismissedOutflowIds: rows.filter((r) => r.inflow_id === row.id).map((r) => r.outflow_id),
          });
        }
        return out;
      }),
    async join(caller, outflowId, inflowId) {
      const result = await markTransfer(
        deps,
        inTransactions(caller.householdId),
        caller,
        outflowId,
        inflowId,
      );
      return done(caller.householdId, result);
    },
    async unjoin(caller, inflowId) {
      return done(
        caller.householdId,
        await unmarkTransfer(deps, inTransactions(caller.householdId), caller, inflowId),
      );
    },
    async dismiss(caller, outflowId, inflowId) {
      return done(
        caller.householdId,
        await dismissTransfer(deps, inTransactions(caller.householdId), caller, outflowId, inflowId),
      );
    },
    undismiss: (householdId, outflowId, inflowId) =>
      db.inHousehold(householdId, async (q) => {
        await q.query(
          `DELETE FROM transfer_dismissals WHERE household_id = $1 AND outflow_id = $2 AND inflow_id = $3`,
          [householdId, outflowId, inflowId],
        );
        await transactionsTx(q).insertTransferUnpair(householdId, outflowId, inflowId);
      }),
  };
}

export const ONE_SIDED_ENTITY = "one-sided-transfers";
export const MARK_TRANSFER_ACTION = "transactions.mark-transfer";
export const NOT_TRANSFER_ACTION = "transactions.not-a-transfer";

const STATES = ["flagged", "marked", "dismissed"] as const;

export function createOneSidedBulkActions(deps: {
  readonly db: ModuleDatabase;
  readonly ports: TransferPairingPorts;
  readonly enabled: (householdId: string) => Promise<boolean>;
}): { readonly targets: readonly BulkTarget[]; readonly actions: readonly BulkActionHandler[] } {
  const { db } = deps;
  const writes = pairingDeps(deps.ports);
  const { inTransactions, settle } = runner(db, writes);
  /** Why a row takes no one-sided decision, by id; read for the plan's summary. */
  const issuesOf = (householdId: string, ids: readonly string[]) =>
    db.inHousehold(householdId, async (q) => {
      const tx = transactionsTx(q);
      const out = new Map<string, string>();
      for (const id of ids) {
        const row = await tx.find(householdId, id);
        const issue = row ? oneSidedIssues(row)[0] : undefined;
        if (issue) out.set(id, `transaction.${issue}`);
      }
      return out;
    });
  const target: BulkTarget = {
    entity: ONE_SIDED_ENTITY,
    // The selection is the ticked rows of «Односторонні»: no filter is offered.
    select: () => Promise.resolve({ invalid: true }),
    async read(caller, ids) {
      const out = new Map<string, BulkRecord>();
      if (caller.scoped) return out;
      return db.inHousehold(caller.householdId, async (q) => {
        const tx = transactionsTx(q);
        for (const id of ids) {
          const row = await tx.find(caller.householdId, id);
          if (!row) continue;
          out.set(id, {
            id,
            version: row.version,
            values: {
              state: row.oneSided?.state ?? null,
              evidence: row.oneSided ? row.oneSided.evidence.join(",") : null,
            },
          });
        }
        return out;
      });
    },
    async write(caller, id, expectedVersion, values) {
      if (caller.scoped) return { kind: "unavailable" };
      const state = STATES.find((s) => s === values["state"]) ?? null;
      const next = state && { state, evidence: values["evidence"] ? values["evidence"].split(",") : [] };
      const result = await inTransactions(caller.householdId)(async (tx) => {
        const current = await tx.lock(caller.householdId, id);
        if (!current) return { kind: "unavailable" as const };
        if (current.version !== expectedVersion) return { kind: "conflict" as const };
        const [issue] = oneSidedIssues(current);
        if (issue) return { kind: "invalid" as const, issue: `transaction.${issue}` };
        if (await anyClosed(writes, tx, caller.householdId, [current]))
          return { kind: "invalid" as const, issue: "account.closed" };
        const written = await writeOneSided(tx, caller.actorId, caller.householdId, current, next);
        return { kind: "changed" as const, version: written.row.version, handOff: written.handOff };
      });
      if (result.kind !== "changed") return result;
      await settle(caller.householdId, [result.handOff]);
      return { kind: "changed", version: result.version };
    },
  };
  const decide = (name: string, isTransfer: boolean): BulkActionHandler => ({
    name,
    entity: ONE_SIDED_ENTITY,
    params: z.strictObject({}).optional(),
    enabled: (caller) => deps.enabled(caller.householdId),
    async plan(caller, records) {
      const issues = await issuesOf(
        caller.householdId,
        records.map((r) => r.id),
      );
      return new Map(
        records.map((r): [string, PlannedChange] => {
          const issue = issues.get(r.id);
          if (issue) return [r.id, { kind: "invalid", issue }];
          const state = STATES.find((s) => s === r.values["state"]);
          const current = state ? { state, evidence: [] } : null;
          const next = decidedOneSided(current, isTransfer);
          if (next.state === state) return [r.id, { kind: "unchanged" }];
          return [
            r.id,
            { kind: "change", after: { state: next.state, evidence: r.values["evidence"] ?? "" } },
          ];
        }),
      );
    },
  });
  return {
    targets: [target],
    actions: [decide(MARK_TRANSFER_ACTION, true), decide(NOT_TRANSFER_ACTION, false)],
  };
}
