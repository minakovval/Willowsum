import type { HouseholdQueryRunner, ModuleDatabase } from "../../../../platform/db/module-db.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import {
  applyHandOff,
  dismissTransfer,
  markTransfer,
  unmarkTransfer,
  type TransferDeps,
  type TransferResult,
  type TransactionsTx,
} from "../../application/index.ts";
import { transactionsTx } from "../db/store.ts";
import { transactionRows } from "../queue/hand-off.ts";

/**
 * IMP-03@PoC FR 32, FR 33: what the bulk actions of «Пари → Пропозиції» (module transfer-matching) do to the
 * transactions. A transfer is joined, taken apart and dismissed by the rules of the single actions (the rows locked and
 * checked), without a per-row audit entry — the action's one group entry holds it. An undo also remembers both
 * operations in `auto_join_blocks`, under their locks and before the proposal comes back.
 */

export interface PairingFacts {
  readonly version: number;
  readonly amount: string;
  readonly date: string;
}

export interface TransferPairState {
  readonly outflowId: string;
  readonly inflowId: string;
  readonly state: "pair" | "dismissed";
}

export interface TransactionPairing {
  /** The stored facts of the rows of `ids` in the space; an unknown id is absent. */
  facts(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, PairingFacts>>;
  /** Every confirmed transfer and every «Не пара» of one in the space. */
  transferPairs(householdId: string): Promise<readonly TransferPairState[]>;
  /** What `transferPairs` says of this one pair; null — neither confirmed nor dismissed. */
  transferPair(householdId: string, outflowId: string, inflowId: string): Promise<TransferPairState | null>;
  /** False — refused by the rules of «Поєднати в пару», or the pair was dismissed meanwhile. */
  join(householdId: string, actorId: string, outflowId: string, inflowId: string): Promise<boolean>;
  unjoin(householdId: string, actorId: string, outflowId: string, inflowId: string): Promise<boolean>;
  dismiss(householdId: string, actorId: string, outflowId: string, inflowId: string): Promise<boolean>;
  undismiss(householdId: string, outflowId: string, inflowId: string): Promise<boolean>;
  /** The system joins no pair with these operations from now on. */
  block(householdId: string, ids: readonly string[]): Promise<void>;
}

/** The pair was dismissed by another request: thrown inside the join so that nothing of it is stored. */
class Dismissed extends Error {
  override readonly name = "Dismissed";
}

const insertBlocks = (q: HouseholdQueryRunner, householdId: string, ids: readonly string[]) =>
  q.query(
    `INSERT INTO auto_join_blocks (household_id, transaction_id) SELECT $1, unnest($2::uuid[])
     ON CONFLICT DO NOTHING`,
    [householdId, [...ids]],
  );

export function createPairing(deps: {
  readonly db: ModuleDatabase;
  readonly transfers: TransferDeps;
}): TransactionPairing {
  const { db, transfers } = deps;
  /** A transaction of the module whose hand-offs write no audit entry of their own. */
  const grouped = <T>(
    householdId: string,
    work: (tx: TransactionsTx, q: HouseholdQueryRunner) => Promise<T>,
  ) =>
    db.inHousehold(householdId, (q) => {
      const tx = transactionsTx(q);
      return work(
        {
          ...tx,
          enqueueHandOff: (household, handOff) => tx.enqueueHandOff(household, { ...handOff, grouped: true }),
        },
        q,
      );
    });
  const settle = async (householdId: string, result: TransferResult): Promise<boolean> => {
    if (result.kind !== "ok") return false;
    try {
      for (const handOff of result.handOffs)
        await applyHandOff(
          transfers,
          transactionRows((work) => db.inHousehold(householdId, work)),
          householdId,
          { ...handOff, grouped: true },
        );
    } catch (error) {
      // The jobs are queued: the worker finishes them (class only, never a value).
      logEvent("transactions.hand_off_deferred", "warn", {
        "ws.module": "transactions",
        "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
      });
    }
    return true;
  };
  const block = (householdId: string, ids: readonly string[]) =>
    db.inHousehold(householdId, async (q) => {
      const tx = transactionsTx(q);
      const present = [];
      for (const id of [...ids].sort()) if (await tx.lock(householdId, id)) present.push(id);
      await insertBlocks(q, householdId, present);
    });
  return {
    block,
    async facts(householdId, ids) {
      return db.inHousehold(householdId, async (q) => {
        const { rows } = await q.query<{ id: string; version: number; amount: string; date: string }>(
          `SELECT id::text, version, amount::text, occurred_on::text AS date FROM transactions
            WHERE household_id = $1 AND id = ANY($2::uuid[])`,
          [householdId, [...ids]],
        );
        return new Map(rows.map((r) => [r.id, { version: r.version, amount: r.amount, date: r.date }]));
      });
    },
    async transferPairs(householdId) {
      return db.inHousehold(householdId, async (q) => {
        const { rows } = await q.query<{
          outflow_id: string;
          inflow_id: string;
          state: "pair" | "dismissed";
        }>(
          `SELECT outflow_id::text, inflow_id::text, 'pair' AS state FROM transfers WHERE household_id = $1
           UNION ALL
           SELECT outflow_id::text, inflow_id::text, 'dismissed' FROM transfer_dismissals WHERE household_id = $1`,
          [householdId],
        );
        return rows.map((r) => ({ outflowId: r.outflow_id, inflowId: r.inflow_id, state: r.state }));
      });
    },
    async transferPair(householdId, outflowId, inflowId) {
      return db.inHousehold(householdId, async (q) => {
        const { rows } = await q.query<{ state: "pair" | "dismissed" }>(
          `SELECT 'pair' AS state FROM transfers
            WHERE household_id = $1 AND outflow_id = $2 AND inflow_id = $3
           UNION ALL
           SELECT 'dismissed' FROM transfer_dismissals
            WHERE household_id = $1 AND outflow_id = $2 AND inflow_id = $3`,
          [householdId, outflowId, inflowId],
        );
        const found = rows.find((r) => r.state === "pair") ?? rows[0];
        return found ? { outflowId, inflowId, state: found.state } : null;
      });
    },
    async join(householdId, actorId, outflowId, inflowId) {
      try {
        const result = await markTransfer(
          transfers,
          (work) =>
            grouped(householdId, (tx, q) =>
              work({
                ...tx,
                // Under the rows' locks, as «Не пара» takes them: never a pair next to its rejection.
                insertTransfer: async (household, link) => {
                  const { rowCount } = await q.query(
                    `SELECT 1 FROM transfer_dismissals
                      WHERE household_id = $1 AND outflow_id = $2 AND inflow_id = $3`,
                    [household, outflowId, inflowId],
                  );
                  if (rowCount) throw new Dismissed();
                  await tx.insertTransfer(household, link);
                },
              }),
            ),
          { householdId, accountId: actorId },
          outflowId,
          inflowId,
        );
        return await settle(householdId, result);
      } catch (error) {
        if (error instanceof Dismissed) return false;
        throw error;
      }
    },
    async unjoin(householdId, actorId, outflowId, inflowId) {
      await block(householdId, [outflowId, inflowId]);
      const result = await unmarkTransfer(
        transfers,
        (work) => grouped(householdId, work),
        { householdId, accountId: actorId },
        outflowId,
      );
      return settle(householdId, result);
    },
    async dismiss(householdId, actorId, outflowId, inflowId) {
      const result = await dismissTransfer(
        transfers,
        (work) => grouped(householdId, work),
        { householdId, accountId: actorId },
        outflowId,
        inflowId,
      );
      return settle(householdId, result);
    },
    async undismiss(householdId, outflowId, inflowId) {
      await block(householdId, [outflowId, inflowId]);
      return db.inHousehold(householdId, async (q) => {
        const { rowCount } = await q.query(
          `DELETE FROM transfer_dismissals WHERE household_id = $1 AND outflow_id = $2 AND inflow_id = $3`,
          [householdId, outflowId, inflowId],
        );
        return rowCount === 1;
      });
    },
  };
}
