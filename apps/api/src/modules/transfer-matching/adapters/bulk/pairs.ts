import { createHash } from "node:crypto";
import { z } from "zod";
import type { HouseholdQueryRunner, ModuleDatabase } from "../../../../platform/db/module-db.ts";
import type { PairingFacts, TransactionPairing } from "../../../transactions/index.ts";
import type {
  BulkActionHandler,
  BulkCaller,
  BulkRecord,
  BulkTarget,
  PlannedChange,
} from "../../../bulk-actions/index.ts";
import {
  confirmHold,
  confirmRefund,
  dismissHold,
  dismissRefund,
  holdingSides,
  unpairHold,
  unpairRefund,
  type HoldDeps,
  type ProposalDeps,
  type RefundDeps,
} from "../../application/index.ts";
import { deleteDismissal, isDismissed } from "../db/dismissal-store.ts";
import { holdTx } from "../db/hold-store.ts";
import { refundTx } from "../db/refund-store.ts";
import {
  familyOf,
  idOfProposal,
  linkOfProposal,
  openProposals,
  TOTAL_MAX,
  unambiguousOfSpace,
} from "../open-proposals.ts";
import { proposalId, type PairFamily } from "../proposal-ids.ts";

/**
 * IMP-03@PoC FR 32, FR 33 (DAT-03@PoC FR 2): «Підтвердити» and «Не пара» of the ticked cards of «Пропозиції», and
 * «Підтвердити всі» (the filter `unambiguous.eq:true`: every unambiguous proposal of the space, not only the listed
 * ones). A record is one card; its values are what it is now (`state`), its transactions (`pair`), so «Відмінити»
 * knows what to take back, and whether an open card is ambiguous (`ambiguous`: not planned, stored or audited). Pairs
 * are written by the rules of the single actions; the action's one group entry is their audit.
 */
export const PROPOSALS_ENTITY = "transfer-proposals";
export const CONFIRM_PROPOSALS_ACTION = "proposals.confirm";
export const REJECT_PROPOSALS_ACTION = "proposals.not-pair";
const UNAMBIGUOUS_FILTER = "unambiguous.eq:true";
type State = "proposed" | "pair" | "dismissed";

interface Card {
  readonly family: PairFamily;
  readonly secondId: string;
  /** The first transaction of the pair; a refund card with a list — every purchase of it, the suggested one first. */
  readonly firstIds: readonly string[];
  readonly state: State;
  /** An open card only: «Підтвердити» skips it. Another card's action can change it, so the version does not hold it. */
  readonly ambiguous?: boolean;
  /** When a confirmed refund or hold pair was stored: the same two confirmed again are another pair. */
  readonly since?: string | undefined;
}

const refOf = (card: Card) => `${card.family}:${card.secondId}:${card.firstIds.join(",")}`;

function cardOf(ref: string, state: State): Card {
  const [family, secondId, firsts] = ref.split(":");
  return { family: family as PairFamily, secondId: secondId!, firstIds: firsts!.split(","), state };
}

/** The confirmed refund and hold pairs of the space (`first_id` the purchase or the hold), or only of one `second_id`. */
async function confirmedPairs(q: HouseholdQueryRunner, householdId: string, secondId: string | null = null) {
  const { rows } = await q.query<{
    family: "refund" | "hold";
    first_id: string;
    second_id: string;
    since: string;
  }>(
    `SELECT 'refund' AS family, purchase_id::text AS first_id, refund_id::text AS second_id, created_at::text AS since
       FROM refund_pairs WHERE household_id = $1 AND ($2::uuid IS NULL OR refund_id = $2)
     UNION ALL
     SELECT 'hold', hold_id::text, charge_id::text, created_at::text
       FROM hold_pairs WHERE household_id = $1 AND ($2::uuid IS NULL OR charge_id = $2)`,
    [householdId, secondId],
  );
  return rows;
}

/**
 * The card's version: what it is, and the facts that must not have changed — the rows' versions for a confirmed pair (a
 * side edited after the action is not taken apart), else the amounts and dates (a «Не пара» of another card writes a
 * shared row without changing either).
 */
function versionOf(card: Card, facts: ReadonlyMap<string, PairingFacts>): number {
  const of = (id: string) => {
    const row = facts.get(id);
    if (!row) return "";
    return card.state === "pair" ? String(row.version) : `${row.amount}@${row.date}`;
  };
  // An open and a dismissed card read alike: a retry writes the rest of its list again, not a conflict. The text is
  // the one the versions stored by earlier actions were made of.
  const state = card.state === "pair" ? "pair" : "ambiguous";
  const text = [card.family, state, card.firstIds[0]!, card.secondId];
  text.push(of(card.firstIds[0]!), of(card.secondId), card.since ?? "");
  return 1 + parseInt(createHash("sha256").update(text.join("|")).digest("hex").slice(0, 7), 16);
}

/** A refusal thrown inside a transaction, so that nothing of the refused pair stays in it. */
class Refused extends Error {
  override readonly name = "Refused";
}

export function createPairBulkActions(deps: {
  readonly db: ModuleDatabase;
  readonly proposals: ProposalDeps;
  readonly refunds: RefundDeps;
  readonly holds: HoldDeps;
  readonly pairing: TransactionPairing;
  /** «Очевидна пара» is on: a refund several purchases fit is one card with their list. */
  readonly listsPurchases: (householdId: string) => Promise<boolean>;
  /** The release flag of transfers (`transactions.transfers`) for the space. */
  readonly enabled: (householdId: string) => Promise<boolean>;
}): { readonly targets: readonly BulkTarget[]; readonly actions: readonly BulkActionHandler[] } {
  const { db, pairing, refunds, holds } = deps;
  const open = async (householdId: string) =>
    openProposals(
      { deps: deps.proposals, refunds, holds },
      (work) => db.inHousehold(householdId, work),
      householdId,
      await deps.listsPurchases(householdId),
      TOTAL_MAX,
    );

  /** Every card of the space by id: the open proposals, the confirmed pairs and the «Не пара» ones. */
  async function cards(householdId: string): Promise<ReadonlyMap<string, Card>> {
    const found = new Map<string, Card>();
    const add = (card: Card) => {
      const id = proposalId(card.family, card.firstIds[0]!, card.secondId);
      if (!found.has(id)) found.set(id, card);
    };
    const pair = (family: PairFamily, firstId: string, secondId: string, state: State, since?: string) =>
      add({ family, firstIds: [firstId], secondId, state, since });
    const transfers = await pairing.transferPairs(householdId);
    const stored = await db.inHousehold(householdId, async (q) => ({
      confirmed: await confirmedPairs(q, householdId),
      rejectedRefunds: await refundTx(q).dismissed(householdId),
      rejectedHolds: await holdTx(q).dismissed(householdId),
    }));
    // Confirmed first, then open, then dismissed: what a card is now wins.
    for (const t of transfers) if (t.state === "pair") pair("transfer", t.outflowId, t.inflowId, "pair");
    for (const p of stored.confirmed) pair(p.family, p.first_id, p.second_id, "pair", p.since);
    const opened = await open(householdId);
    const unambiguous = unambiguousOfSpace(opened);
    for (const p of opened.items) {
      const link = linkOfProposal(p);
      const listed = p.kind === "refund" ? opened.choices.get(link.secondId) : undefined;
      add({
        family: familyOf(p),
        // The shown pair first, then the other purchases of its list.
        firstIds: [...new Set([link.firstId, ...(listed ?? []).map((c) => c.outflow.transactionId)])],
        secondId: link.secondId,
        state: "proposed",
        ambiguous: !unambiguous.has(idOfProposal(p)),
      });
    }
    for (const t of transfers)
      if (t.state === "dismissed") pair("transfer", t.outflowId, t.inflowId, "dismissed");
    for (const [family, keys] of [
      ["refund", stored.rejectedRefunds],
      ["hold", stored.rejectedHolds],
    ] as const)
      for (const key of keys) {
        const [firstId, secondId] = key.split(":");
        pair(family, firstId!, secondId!, "dismissed");
      }
    return found;
  }

  const factsOf = (householdId: string, of: readonly Card[]) =>
    pairing.facts(
      householdId,
      of.flatMap((c) => [c.firstIds[0]!, c.secondId]),
    );

  /** What the single action's storage says of the card's pair now: confirmed, dismissed or neither. */
  async function stored(
    householdId: string,
    card: Card,
  ): Promise<{ readonly state: "pair" | "dismissed"; readonly since?: string } | null> {
    const [firstId, secondId] = [card.firstIds[0]!, card.secondId];
    const family = card.family;
    if (family === "transfer") return pairing.transferPair(householdId, firstId, secondId);
    return db.inHousehold(householdId, async (q) => {
      if (await isDismissed(q, householdId, family, firstId, secondId)) return { state: "dismissed" };
      const pairs = await confirmedPairs(q, householdId, secondId);
      const pair = pairs.find((p) => p.family === family && p.first_id === firstId);
      return pair ? { state: "pair", since: pair.since } : null;
    });
  }

  async function confirm(caller: BulkCaller, card: Card): Promise<boolean> {
    const { householdId, actorId: accountId } = caller;
    const who = { householdId, accountId };
    const [firstId, secondId] = [card.firstIds[0]!, card.secondId];
    if (card.family === "transfer") return pairing.join(householdId, accountId, firstId, secondId);
    const work = async () => {
      if (card.family === "hold") {
        await db.inHousehold(householdId, async (q) => {
          const tx = holdTx(q);
          if (await isDismissed(q, householdId, "hold", firstId, secondId)) throw new Refused();
          const r = await confirmHold(holds, tx, who, { holdId: firstId, chargeId: secondId });
          if (r.kind !== "ok") throw new Refused();
        });
        return;
      }
      const pair = { purchaseId: firstId, refundId: secondId };
      // «Не пара» locks the same rows first: none lands while they are held here.
      await holdingSides(refunds, householdId, pair, (held) =>
        db.inHousehold(householdId, async (q) => {
          const tx = refundTx(q);
          if (await isDismissed(q, householdId, "refund", firstId, secondId)) throw new Refused();
          const r = await confirmRefund(held, tx, who, pair);
          if (r.kind !== "ok") throw new Refused();
        }),
      );
    };
    try {
      await work();
      return true;
    } catch (error) {
      if (error instanceof Refused) return false;
      throw error;
    }
  }

  async function reject(caller: BulkCaller, card: Card): Promise<boolean> {
    const { householdId, actorId: accountId } = caller;
    const who = { householdId, accountId };
    const { secondId } = card;
    if (card.family === "transfer")
      return pairing.dismiss(householdId, accountId, card.firstIds[0]!, secondId);
    for (const [i, firstId] of card.firstIds.entries()) {
      const result =
        card.family === "hold"
          ? await db.inHousehold(householdId, (q) =>
              dismissHold(holds, holdTx(q), who, { holdId: firstId, chargeId: secondId }),
            )
          : await holdingSides(refunds, householdId, { purchaseId: firstId, refundId: secondId }, (held) =>
              db.inHousehold(householdId, (q) =>
                dismissRefund(held, refundTx(q), who, { purchaseId: firstId, refundId: secondId }),
              ),
            );
      // The card is rejected once its shown pair is; a listed purchase that is not free any more has no pair to reject.
      if (i === 0 && result.kind !== "ok") return false;
    }
    return true;
  }

  /** «Відмінити»: the proposal comes back and the system joins none of its operations from now on. */
  async function takeBack(caller: BulkCaller, card: Card, from: "pair" | "dismissed"): Promise<boolean> {
    const { householdId, actorId: accountId } = caller;
    const who = { householdId, accountId };
    const [firstId, secondId] = [card.firstIds[0]!, card.secondId];
    if (card.family === "transfer")
      return from === "pair"
        ? pairing.unjoin(householdId, accountId, firstId, secondId)
        : pairing.undismiss(householdId, firstId, secondId);
    await pairing.block(householdId, [secondId, ...card.firstIds]);
    const family = card.family;
    return db.inHousehold(householdId, async (q) => {
      if (from === "dismissed") {
        for (const id of card.firstIds) await deleteDismissal(q, householdId, family, id, secondId);
        return true;
      }
      const result =
        family === "refund"
          ? await unpairRefund(refunds, refundTx(q), who, secondId)
          : await unpairHold(holds, holdTx(q), who, firstId);
      return result.kind === "ok";
    });
  }

  const target: BulkTarget = {
    entity: PROPOSALS_ENTITY,
    async select(caller, filter, excluded) {
      if (filter.length !== 1 || filter[0] !== UNAMBIGUOUS_FILTER) return { invalid: true };
      if (caller.scoped) return { ids: [], count: 0 };
      const out = new Set(excluded);
      const ids = [...unambiguousOfSpace(await open(caller.householdId))].filter((id) => !out.has(id));
      return { ids, count: ids.length };
    },
    async read(caller, ids) {
      if (caller.scoped) return new Map();
      const all = await cards(caller.householdId);
      const asked = ids.flatMap((id) => {
        const card = all.get(id);
        return card ? [[id, card] as const] : [];
      });
      const facts = await factsOf(
        caller.householdId,
        asked.map(([, card]) => card),
      );
      return new Map(
        asked.map(([id, card]): [string, BulkRecord] => [
          id,
          {
            id,
            version: versionOf(card, facts),
            values: { state: card.state, pair: refOf(card), ambiguous: card.ambiguous ? "yes" : null },
          },
        ]),
      );
    },
    async write(caller, _id, expectedVersion, values) {
      const { householdId } = caller;
      const next = values["state"] as State | undefined;
      const ref = values["pair"];
      if (caller.scoped || !next || !ref) return { kind: "unavailable" };
      const card = cardOf(ref, next);
      const now = await stored(householdId, card);
      const versionAs = async (state: State, since?: string) =>
        versionOf({ ...card, state, since }, await factsOf(householdId, [card]));
      let done: boolean;
      if (next === "pair") {
        // State, amounts and dates again; the ambiguity was asked of this part's read (`stillHolds`).
        if (now !== null || (await versionAs("proposed")) !== expectedVersion) return { kind: "conflict" };
        done = await confirm(caller, card);
      } else if (next === "dismissed") {
        if (now?.state === "pair") return { kind: "conflict" };
        done = await reject(caller, card);
      } else {
        if (now !== null && (await versionAs(now.state, now.since)) !== expectedVersion)
          return { kind: "conflict" };
        done = now === null || (await takeBack(caller, card, now.state));
      }
      if (!done) return { kind: "invalid", issue: "proposal.refused" };
      return { kind: "changed", version: await versionAs(next, (await stored(householdId, card))?.since) };
    },
  };

  const decide = (name: string, to: "pair" | "dismissed"): BulkActionHandler => ({
    name,
    entity: PROPOSALS_ENTITY,
    params: z.strictObject({}).optional(),
    enabled: (caller) => deps.enabled(caller.householdId),
    plan(_caller, records) {
      const planned = (record: BulkRecord): PlannedChange => {
        const state = record.values["state"];
        if (state === to) return { kind: "unchanged" };
        if (state === "pair") return { kind: "invalid", issue: "proposal.confirmed" };
        if (state === "dismissed") return { kind: "invalid", issue: "proposal.rejected" };
        if (to === "pair" && record.values["ambiguous"] === "yes")
          return { kind: "invalid", issue: "proposal.ambiguous" };
        return { kind: "change", after: { state: to, pair: record.values["pair"] ?? null } };
      };
      return Promise.resolve(new Map(records.map((r) => [r.id, planned(r)])));
    },
    ...(to === "pair" && { stillHolds: (record: BulkRecord) => record.values["ambiguous"] !== "yes" }),
  });

  return {
    targets: [target],
    actions: [decide(CONFIRM_PROPOSALS_ACTION, "pair"), decide(REJECT_PROPOSALS_ACTION, "dismissed")],
  };
}
