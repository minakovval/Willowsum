import { createHash } from "node:crypto";
import { z } from "zod";
import type { HouseholdQueryRunner, ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type {
  BulkActionHandler,
  BulkCaller,
  BulkRecord,
  BulkTarget,
  BulkWrite,
  PlannedChange,
} from "../../../bulk-actions/index.ts";
import type { TransferPairing } from "../../../transactions/index.ts";
import {
  confirmHold,
  confirmRefund,
  dismissHold,
  dismissRefund,
  unpairHold,
  unpairRefund,
} from "../../application/index.ts";
import { holdTx } from "../db/hold-store.ts";
import { refundTx } from "../db/refund-store.ts";
import { openProposals, proposalViews, type ProposalsContext } from "../http/routes.ts";
import type { TransferMatchingServices } from "../http/services.ts";

/**
 * IMP-03@PoC FR 32, FR 33 (DAT-03@PoC FR 2): «Підтвердити» and «Не пара» of the ticked proposals, and «Підтвердити
 * всі» (the selection by filter `unambiguous.eq:true`). A record's id is the proposal's second transaction (open
 * proposals are one-to-one). Its values are references `<kind>:<the other transaction>`: `pair` — the confirmed pair,
 * `dismissed` — «Не пара», comma-joined; an action changes one of the two, so the undo writes the old one back. Each
 * write follows the single action's rules and writes no audit entry of its own (FR 11).
 */
export const PROPOSALS_ENTITY = "transfer-proposals";
export const CONFIRM_PAIRS_ACTION = "proposals.confirm";
export const REJECT_PAIRS_ACTION = "proposals.not-pair";
export const UNAMBIGUOUS_FILTER = "unambiguous.eq:true";

/** Far above a space's size, as the total's (FR 34). */
const ALL = 100_000;

interface Facts {
  readonly version: number;
  readonly pair: string | null;
  readonly dismissed: readonly string[];
}

const listOf = (value: string | null | undefined): string[] => (value ? value.split(",") : []);
const refOf = (ref: string) => {
  const [kind, partner] = ref.split(":") as [string, string];
  return { kind, partner };
};

export function createPairBulkActions(deps: {
  /** The transfer-matching module's own database. */
  readonly db: ModuleDatabase;
  /** The routes' services: the pair reads; `refunds` and `holds` with no audit of their own. */
  readonly services: TransferMatchingServices;
  readonly pairing: TransferPairing;
  readonly enabled: (householdId: string) => Promise<boolean>;
}): { readonly targets: readonly BulkTarget[]; readonly actions: readonly BulkActionHandler[] } {
  const { db, services, pairing } = deps;
  const refunds = services.refunds!;
  const holds = services.holds!;

  const inHousehold = <T>(householdId: string, work: (q: HouseholdQueryRunner) => Promise<T>) =>
    db.inHousehold(householdId, work);

  const views = async (householdId: string) => {
    const ctx: ProposalsContext = {
      principal: { householdId },
      services,
      inHousehold: (work) => inHousehold(householdId, work),
    };
    return proposalViews(await openProposals(ctx, ALL));
  };

  /** The stored state of `ids`: the confirmed pair and the dismissals each is the second transaction of. */
  async function factsOf(householdId: string, ids: readonly string[]): Promise<ReadonlyMap<string, Facts>> {
    const stored = await inHousehold(householdId, async (q) => {
      const { rows } = await q.query<{ id: string; ref: string; confirmed: boolean }>(
        `SELECT refund_id::text AS id, 'refund:' || purchase_id::text AS ref, true AS confirmed
           FROM refund_pairs WHERE household_id = $1 AND refund_id = ANY($2::uuid[])
         UNION ALL
         SELECT charge_id::text, 'hold:' || hold_id::text, true
           FROM hold_pairs WHERE household_id = $1 AND charge_id = ANY($2::uuid[])
         UNION ALL
         SELECT second_id::text, kind || ':' || first_id::text, false
           FROM pair_dismissals WHERE household_id = $1 AND second_id = ANY($2::uuid[])`,
        [householdId, [...ids]],
      );
      return rows;
    });
    const rows = await pairing.facts(householdId, ids);
    const partners = [
      ...stored.map((s) => refOf(s.ref).partner),
      ...[...rows.values()].flatMap((r) => [
        ...(r.transferOutflowId ? [r.transferOutflowId] : []),
        ...r.dismissedOutflowIds,
      ]),
    ];
    const others = await pairing.facts(householdId, partners);
    const out = new Map<string, Facts>();
    for (const [id, row] of rows) {
      const own = stored.filter((s) => s.id === id);
      const pair = row.transferOutflowId
        ? `transfer:${row.transferOutflowId}`
        : (own.find((s) => s.confirmed)?.ref ?? null);
      const dismissed = [
        ...own.filter((s) => !s.confirmed).map((s) => s.ref),
        ...row.dismissedOutflowIds.map((o) => `transfer:${o}`),
      ].sort();
      const seen = [pair, ...dismissed].map((ref) =>
        ref === null ? "" : `${ref}@${others.get(refOf(ref).partner)?.version ?? 0}`,
      );
      const hash = createHash("sha256")
        .update([row.version, ...seen].join("|"))
        .digest();
      out.set(id, { version: hash.readUInt32BE(0) >>> 1 || 1, pair, dismissed });
    }
    return out;
  }

  async function confirm(caller: BulkCaller, id: string, ref: string): Promise<string | null> {
    const { kind, partner } = refOf(ref);
    const who = { householdId: caller.householdId, accountId: caller.actorId };
    if (kind === "transfer") return (await pairing.join(who, partner, id)) ? null : "pair.refused";
    if (kind === "refund")
      return inHousehold(caller.householdId, async (q) => {
        const tx = refundTx(q);
        await tx.lock(caller.householdId);
        const result = await confirmRefund(refunds, tx, who, { purchaseId: partner, refundId: id });
        return result.kind === "ok" ? null : "pair.refused";
      });
    // A refusal after the pair row is thrown, so the row is rolled back.
    const refused = new Error("the hold pair is refused");
    try {
      await inHousehold(caller.householdId, async (q) => {
        const result = await confirmHold(holds, holdTx(q), who, { holdId: partner, chargeId: id });
        if (result.kind !== "ok") throw refused;
      });
    } catch (error) {
      if (error === refused) return "pair.refused";
      throw error;
    }
    return null;
  }

  async function unpair(caller: BulkCaller, id: string, ref: string): Promise<boolean> {
    const { kind, partner } = refOf(ref);
    const who = { householdId: caller.householdId, accountId: caller.actorId };
    if (kind === "transfer") return pairing.unjoin(who, id);
    return inHousehold(caller.householdId, async (q) => {
      if (kind === "refund") return (await unpairRefund(refunds, refundTx(q), who, id)).kind === "ok";
      return (await unpairHold(holds, holdTx(q), who, partner)).kind === "ok";
    });
  }

  async function dismiss(caller: BulkCaller, id: string, ref: string): Promise<boolean> {
    const { kind, partner } = refOf(ref);
    const who = { householdId: caller.householdId, accountId: caller.actorId };
    if (kind === "transfer") return pairing.dismiss(who, partner, id);
    return inHousehold(caller.householdId, async (q) => {
      if (kind === "refund")
        return (
          (await dismissRefund(refunds, refundTx(q), who, { purchaseId: partner, refundId: id })).kind ===
          "ok"
        );
      return (await dismissHold(holds, holdTx(q), who, { holdId: partner, chargeId: id })).kind === "ok";
    });
  }

  /** The undo of «Не пара»: the pair comes back to «Пропозиції»; the system never joins it by itself (FR 26). */
  async function undismiss(caller: BulkCaller, id: string, ref: string): Promise<void> {
    const { kind, partner } = refOf(ref);
    if (kind === "transfer") return pairing.undismiss(caller.householdId, partner, id);
    await inHousehold(caller.householdId, async (q) => {
      await q.query(
        `DELETE FROM pair_dismissals WHERE household_id = $1 AND kind = $2 AND first_id = $3 AND second_id = $4`,
        [caller.householdId, kind, partner, id],
      );
      // A hold is never joined by the system.
      if (kind === "refund") await refundTx(q).recordUnpair(caller.householdId, partner, id);
    });
  }

  const target: BulkTarget = {
    entity: PROPOSALS_ENTITY,
    async select(caller, filter, excluded, limit) {
      if (filter.some((f) => f !== UNAMBIGUOUS_FILTER)) return { invalid: true };
      if (caller.scoped) return { ids: [], count: 0 };
      const out = new Set(excluded);
      const ids = (await views(caller.householdId))
        .filter((v) => (filter.length === 0 || !v.ambiguous) && !out.has(v.id))
        .map((v) => v.id);
      return { ids: ids.slice(0, limit), count: ids.length };
    },
    async read(caller, ids) {
      const out = new Map<string, BulkRecord>();
      if (caller.scoped || ids.length === 0) return out;
      const open = new Map((await views(caller.householdId)).map((v) => [v.id, v]));
      for (const [id, facts] of await factsOf(caller.householdId, ids)) {
        const proposal = open.get(id);
        // A transaction that is no proposal and never was one is not a record of this list.
        if (!proposal && facts.pair === null && facts.dismissed.length === 0) continue;
        const refs = proposal?.partnerIds.map((p) => `${proposal.kind}:${p}`) ?? [];
        out.set(id, {
          id,
          version: facts.version,
          values: {
            pair: facts.pair,
            dismissed: facts.dismissed.join(",") || null,
            proposed: refs.join(",") || null,
            ambiguous: proposal?.ambiguous ? "1" : null,
          },
        });
      }
      return out;
    },
    async write(caller, id, expectedVersion, values): Promise<BulkWrite> {
      if (caller.scoped) return { kind: "unavailable" };
      const current = (await factsOf(caller.householdId, [id])).get(id);
      if (!current) return { kind: "unavailable" };
      if (current.version !== expectedVersion) return { kind: "conflict" };
      if ("pair" in values) {
        const next = values["pair"];
        if (next && current.pair === null) {
          const issue = await confirm(caller, id, next);
          if (issue) return { kind: "invalid", issue };
        } else if (!next && current.pair !== null) {
          if (!(await unpair(caller, id, current.pair))) return { kind: "invalid", issue: "pair.refused" };
        }
      }
      if ("dismissed" in values) {
        const next = listOf(values["dismissed"]);
        for (const ref of next.filter((r) => !current.dismissed.includes(r)))
          if (!(await dismiss(caller, id, ref))) return { kind: "invalid", issue: "pair.refused" };
        for (const ref of current.dismissed.filter((r) => !next.includes(r)))
          await undismiss(caller, id, ref);
      }
      const written = (await factsOf(caller.householdId, [id])).get(id);
      return written ? { kind: "changed", version: written.version } : { kind: "unavailable" };
    },
  };

  const action = (name: string, plan: (record: BulkRecord) => PlannedChange): BulkActionHandler => ({
    name,
    entity: PROPOSALS_ENTITY,
    params: z.strictObject({}).optional(),
    enabled: (caller) => deps.enabled(caller.householdId),
    plan: (_caller, records) => Promise.resolve(new Map(records.map((r) => [r.id, plan(r)]))),
  });

  const confirmPairs = action(CONFIRM_PAIRS_ACTION, ({ values }) => {
    if (values["pair"]) return { kind: "unchanged" };
    const proposed = values["proposed"];
    if (!proposed) return { kind: "invalid", issue: "pair.not_proposed" };
    if (values["ambiguous"]) return { kind: "invalid", issue: "pair.ambiguous" };
    return { kind: "change", after: { pair: proposed } };
  });
  const rejectPairs = action(REJECT_PAIRS_ACTION, ({ values }) => {
    if (values["pair"]) return { kind: "invalid", issue: "pair.already_paired" };
    const dismissed = listOf(values["dismissed"]);
    const proposed = listOf(values["proposed"]);
    if (proposed.length === 0)
      return dismissed.length > 0 ? { kind: "unchanged" } : { kind: "invalid", issue: "pair.not_proposed" };
    return {
      kind: "change",
      after: { dismissed: [...new Set([...dismissed, ...proposed])].sort().join(",") },
    };
  });

  return { targets: [target], actions: [confirmPairs, rejectPairs] };
}
