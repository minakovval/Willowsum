import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { BULK_ITEMS_MAX } from "../../../bulk-actions/index.ts";
import {
  confirmHold,
  confirmRefund,
  countedOfConfirmed,
  countedOfProposal,
  dismissHold,
  dismissRefund,
  listConfirmedRefundAndHoldPairs,
  listHoldProposals,
  unpairHold,
  listCounterparts,
  listProposals,
  listRefundProposals,
  listManualSides,
  MANUAL_SIDES_MAX,
  unpairRefund,
  PAIR_LIST_MAX,
  searchPairsAgain,
  sumOfOperations,
  type ConfirmedPair,
  type CountedOperation,
  type OneSidedSide,
  type ReportingTotals,
} from "../../application/index.ts";
import { confidenceOf, fittingPurchases, isAmbiguousPair, shownConfidence } from "../../domain/index.ts";
import type {
  ChosenProposal,
  Counterpart,
  HoldProposal,
  RefundProposal,
  TransferSide,
} from "../../domain/index.ts";
import { refundTx } from "../db/refund-store.ts";
import { holdTx } from "../db/hold-store.ts";
import { transferMatchingServices, type SideFacts } from "./services.ts";

/**
 * «Пари · N» of the page «Транзакції» (FIN-03@PoC FR 5, FR 6, AC2, AC4; wave 2 row 16b): the proposals of transfers
 * between own accounts. The space is the session's (П-5). A scoped member: «Транзакції» are closed by the visibility
 * policy's default — not found. Behind the release flag and feature key `transactions.transfers` (requires
 * `transactions.manual`); no plan limit.
 */
const MODULE = "transfer-matching";
const FEATURE = "transactions.transfers";

const moneySchema = z.object({ amount: z.string(), currency: z.string() });
const sideSchema = z.object({
  transactionId: z.uuid(),
  accountId: z.uuid(),
  /** Signed: the outflow negative, the inflow positive, each in its account's currency. */
  amount: moneySchema,
  date: z.string(),
});

const pairSideSchema = sideSchema.extend({
  /** IMP-03 FR 35: which operation this is — its counterparty (the merchant); null — none. */
  counterparty: z.string().nullable(),
  /** Its description as typed or imported, the bank's text of an imported row with it; null — none. */
  description: z.string().nullable(),
  /** Its category; null — none. */
  categoryId: z.uuid().nullable(),
});

const evidenceSchema = z.array(
  z.object({
    code: z
      .enum([
        "exact-amount",
        "amount-less-fee",
        "rate-within-1",
        "rate-within-3",
        "same-day",
        "days-apart",
        "same-wallet-group",
        "same-merchant",
        "partial-refund",
        "refund-30-days",
        "refund-after-30-days",
        "hold-amount-close",
        "hold-amount-differs",
        "hold-within-3-days",
        "hold-within-10-days",
        "hold-marker",
      ])
      .meta({ "x-extensible-enum": true }),
    points: z.number().int(),
    /** `days-apart`: the days between the sides; else null. */
    days: z.number().int().nullable(),
  }),
);

/** IMP-03@PoC FR 31: a purchase a refund proposal offers, with its own score, word and «чому ці операції». */
const purchaseSchema = pairSideSchema.extend({
  score: z.number().int().min(0).max(100),
  confidence: z.enum(["high", "medium", "low"]),
  evidence: evidenceSchema,
});

const proposalSchema = z.object({
  outflow: pairSideSchema,
  inflow: pairSideSchema,
  /** Edge case 1: the earlier side's date. */
  date: z.string(),
  /**
   * IMP-03@PoC FR 2: «переказ між власними рахунками» (two accounts), «обмін валют» (two wallets of one
   * multi-currency account in two currencies), «повернення» (FR 10: `outflow` is the purchase, `inflow` its refund) or
   * «холд → списання» (FR 11: `outflow` is the hold, a pending debit, `inflow` its final charge, a posted debit).
   */
  pairKind: z.enum(["transfer", "exchange", "refund", "hold"]).meta({ "x-extensible-enum": true }),
  /** One currency, or two (a currency transfer, FR 5). */
  kind: z.enum(["same-currency", "cross-currency", "refund", "hold"]).meta({ "x-extensible-enum": true }),
  /**
   * IMP-03@PoC FR 4 (partial refund): a refund pair — the part of the purchase not given back (positive; zero for a full
   * refund); else null.
   */
  shortfall: moneySchema.nullable(),
  /** One currency: the difference, «Комісії банку» once confirmed (FR 8; negative or 0); else null. */
  fee: moneySchema.nullable(),
  /** Two currencies: 1 unit of the outflow's currency in the inflow's, the official rate of the date (or earlier). */
  rate: z.object({ rate: z.string(), date: z.string(), source: z.string() }).nullable(),
  /** Two currencies: the debit at the rate, in the inflow's currency (unrounded). */
  converted: moneySchema.nullable(),
  /** Two currencies: the credit less `converted` (unrounded). */
  difference: moneySchema.nullable(),
  /**
   * IMP-03@PoC FR 21: two currencies — the bank's rate, the actual rate of the pair (credit ÷ debit: 1 unit of the
   * outflow's currency in the inflow's, 18 decimals), next to the reference `rate`; one currency — null.
   */
  bankRate: z.string().nullable(),
  /** IMP-03@PoC FR 4: two currencies — the bank's rate within 1 % or within 3 % of the reference; one currency — null. */
  rateBand: z.enum(["within-1", "within-3"]).meta({ "x-extensible-enum": true }).nullable(),
  /** IMP-03@PoC FR 3: the score 0–100, the sum of the evidence's points; a proposal has at least 55. */
  score: z.number().int().min(0).max(100),
  /** IMP-03@PoC FR 3: high from 80, medium from 65, else low. */
  confidence: z.enum(["high", "medium", "low"]),
  /** IMP-03@PoC FR 4, FR 17: «чому ці операції» — the evidence and its points. */
  evidence: evidenceSchema,
  /**
   * IMP-03@PoC FR 31: a refund that several purchases fit — all of them by date, `outflow` among them; the person chooses
   * one. Absent: one purchase, or «Очевидна пара» is off.
   */
  purchases: z.array(purchaseSchema).optional(),
  /**
   * IMP-03@PoC FR 7: «неоднозначно з…» — other candidates within 5 points that share a side with this pair (the
   * transaction that would take the other side, and that pair's score), best first; empty when none.
   */
  ambiguousWith: z.array(z.object({ transactionId: z.uuid(), score: z.number().int() })),
});

type Texts = { readonly counterparty: string | null; readonly description: string | null };
/** What a side of a pair says of its operation (IMP-03 FR 35). */
type Facts = Texts & { readonly categoryId: string | null };

/**
 * The facts of the sides `ids`, read in one batch each whatever the number of cards. Without the port, or for a side it
 * does not know, `own` (the texts the pair list itself read) stands and there is no category.
 */
async function sideFacts(
  facts: SideFacts | null,
  householdId: string,
  ids: readonly string[],
): Promise<(transactionId: string, own?: Texts) => Facts> {
  const none: Texts = { counterparty: null, description: null };
  const [texts, categories] =
    facts && ids.length > 0
      ? await Promise.all([facts.texts(householdId, ids), facts.categories(householdId, ids)])
      : [[], new Map<string, string>()];
  const byId = new Map(texts.map((t) => [t.transactionId, t]));
  return (transactionId, own = none) => {
    const found = byId.get(transactionId) ?? own;
    return {
      counterparty: found.counterparty,
      description: found.description,
      categoryId: categories.get(transactionId) ?? null,
    };
  };
}

const side = (s: TransferSide): z.input<typeof sideSchema> => ({
  transactionId: s.transactionId,
  accountId: s.accountId,
  amount: s.amount.toJSON(),
  date: s.date,
});

/** A candidate of any kind as the confidence reads it (domain obvious.ts). */
function linkOf(
  first: { readonly transactionId: string },
  second: { readonly transactionId: string },
  score: number,
  refund = false,
) {
  return { firstId: first.transactionId, secondId: second.transactionId, score, refund };
}

const linkOfProposal = (p: ChosenProposal | RefundProposal | HoldProposal) =>
  p.kind === "hold"
    ? linkOf(p.hold, p.charge, p.score)
    : linkOf(p.outflow, p.inflow, p.score, p.kind === "refund");

/**
 * IMP-03@PoC FR 32, FR 33: each open proposal as a bulk action takes it. `id` — its second transaction (the credit; a
 * refund; a hold's charge): open proposals are one-to-one, so it names one. `partnerIds` — the other side, or every
 * purchase that fits a refund. `ambiguous` — «Підтвердити» skips it: another candidate within 5 points, or a refund with
 * several purchases, whatever the confidence shown.
 */
export function proposalViews(open: Awaited<ReturnType<typeof openProposals>>) {
  const scored = [
    ...open.candidates.map((c) => linkOf(c.outflow, c.inflow, c.score)),
    ...(open.found?.candidates ?? []).map((c) => linkOf(c.outflow, c.inflow, c.score, true)),
    ...(open.heldFound?.candidates ?? []).map((c) => linkOf(c.hold, c.charge, c.score)),
  ];
  return open.items.map((p) => {
    const first = p.kind === "hold" ? p.hold : p.outflow;
    const second = p.kind === "hold" ? p.charge : p.inflow;
    const fitting =
      p.kind === "refund" && open.found
        ? fittingPurchases(p, open.found.proposals, open.found.candidates)
        : [];
    return {
      id: second.transactionId,
      kind: p.kind === "hold" || p.kind === "refund" ? p.kind : ("transfer" as const),
      partnerIds: fitting.length ? fitting.map((c) => c.outflow.transactionId) : [first.transactionId],
      ambiguous:
        fitting.length > 0 || p.ambiguousWith.length > 0 || isAmbiguousPair(linkOfProposal(p), scored),
      counted: countedOfProposal(p),
    };
  });
}

/** How many open proposals «Підтвердити всі» would take; all are read when the loaded ones hold none. */
async function unambiguousCount(
  ctx: ProposalsContext,
  open: Awaited<ReturnType<typeof openProposals>>,
): Promise<number> {
  const loaded = proposalViews(open).filter((v) => !v.ambiguous).length;
  if (loaded > 0 || !open.more) return loaded;
  return proposalViews(await openProposals(ctx, TOTAL_MAX)).filter((v) => !v.ambiguous).length;
}

/** FR 30: the amounts of one currency are not equal — a fee, a part refunded, another amount charged. */
function isPartial(p: ChosenProposal | RefundProposal | HoldProposal): boolean {
  if (p.kind === "hold") return !p.hold.amount.equals(p.charge.amount);
  if (p.kind === "refund") return !p.shortfall.isZero();
  return (
    p.outflow.amount.currency === p.inflow.amount.currency &&
    !p.outflow.amount.equals(p.inflow.amount.negated())
  );
}

type BareProposal = Omit<z.input<typeof proposalSchema>, "outflow" | "inflow" | "purchases"> & {
  outflow: z.input<typeof sideSchema>;
  inflow: z.input<typeof sideSchema>;
};

const evidence = (list: ChosenProposal["evidence"]) =>
  list.map((e) => ({ code: e.code, points: e.points, days: e.days ?? null }));

function present(p: ChosenProposal | RefundProposal | HoldProposal): BareProposal {
  if (p.kind === "hold")
    return {
      outflow: side(p.hold),
      inflow: side(p.charge),
      date: p.date,
      pairKind: p.pairKind,
      kind: p.kind,
      shortfall: null,
      fee: null,
      rate: null,
      converted: null,
      difference: null,
      bankRate: null,
      rateBand: null,
      score: p.score,
      confidence: p.confidence,
      evidence: evidence(p.evidence),
      ambiguousWith: p.ambiguousWith.map((a) => ({ transactionId: a.transactionId, score: a.score })),
    };
  if (p.kind === "refund")
    return {
      outflow: side(p.outflow),
      inflow: side(p.inflow),
      date: p.date,
      pairKind: p.pairKind,
      kind: p.kind,
      shortfall: p.shortfall.toJSON(),
      fee: null,
      rate: null,
      converted: null,
      difference: null,
      bankRate: null,
      rateBand: null,
      score: p.score,
      confidence: p.confidence,
      evidence: evidence(p.evidence),
      ambiguousWith: p.ambiguousWith.map((a) => ({ transactionId: a.transactionId, score: a.score })),
    };
  const cross = p.kind === "cross-currency" ? p : null;
  return {
    outflow: side(p.outflow),
    inflow: side(p.inflow),
    date: p.date,
    pairKind: p.pairKind,
    kind: p.kind,
    shortfall: null,
    // IMP-03 FR 21: equal amounts are no fee — null, never "0".
    fee: p.kind === "same-currency" && !p.fee.isZero() ? p.fee.toJSON() : null,
    rate: cross && { rate: cross.rate.rate.toString(), date: cross.rate.date, source: cross.rate.source },
    converted: cross?.converted.toJSON() ?? null,
    difference: cross?.difference.toJSON() ?? null,
    bankRate: cross?.bankRate.toFixed() ?? null,
    rateBand: cross?.rateBand ?? null,
    score: p.score,
    confidence: p.confidence,
    evidence: evidence(p.evidence),
    ambiguousWith: p.ambiguousWith.map((a) => ({ transactionId: a.transactionId, score: a.score })),
  };
}

/**
 * The open proposals of every kind, as the tab lists them — what «Пари · N» counts, after a read and after «Шукати пари
 * знову» alike (IMP-03 FR 28).
 */
/** What a read of the open proposals needs of a request (the bulk actions pass the same, adapters/bulk/pairs.ts). */
export interface ProposalsContext {
  readonly principal: { readonly householdId: string };
  readonly services: ProtectedContext["services"];
  readonly inHousehold: ProtectedContext["inHousehold"];
}

export async function openProposals(ctx: ProposalsContext, max?: number) {
  const { deps } = transferMatchingServices(ctx);
  const { proposals, candidates, more } = await listProposals(deps, ctx.principal.householdId, max);
  // IMP-03@PoC FR 10: the refund pairs are in the same list, newest first; a transaction of a confirmed refund pair is
  // no side of a transfer proposal.
  const { refunds } = transferMatchingServices(ctx);
  const found = refunds
    ? await ctx.inHousehold((q) => listRefundProposals(refunds, refundTx(q), ctx.principal.householdId, max))
    : null;
  const transfers = found
    ? proposals.filter(
        (p) => !found.paired.has(p.outflow.transactionId) && !found.paired.has(p.inflow.transactionId),
      )
    : proposals;
  // IMP-03@PoC FR 11: the hold pairs too; open proposals are one-to-one across the kinds (FR 12), so a hold pair that
  // shares a transaction with a transfer or a refund proposal is left out (those kinds win).
  const { holds } = transferMatchingServices(ctx);
  const heldFound = holds
    ? await ctx.inHousehold((q) => listHoldProposals(holds, holdTx(q), ctx.principal.householdId, max))
    : null;
  // IMP-03@PoC FR 30, FR 31, with «Очевидна пара»: a partial or ambiguous proposal is never «висока», and a refund
  // that several purchases fit is one proposal with their list.
  const { obvious } = transferMatchingServices(ctx);
  const capped = obvious !== null && (await obvious.enabled(ctx.principal.householdId));
  const choices = new Map(
    (capped && found ? found.proposals : []).flatMap((p) => {
      const fitting = fittingPurchases(p, found!.proposals, found!.candidates);
      return fitting.length ? [[p.inflow.transactionId, fitting] as const] : [];
    }),
  );
  const others = [...transfers, ...(found?.proposals ?? [])];
  const taken = new Set([
    ...others.flatMap((p) => [p.outflow.transactionId, p.inflow.transactionId]),
    ...[...choices.values()].flat().map((c) => c.outflow.transactionId),
  ]);
  const held = (heldFound?.proposals ?? []).filter(
    (p) => !taken.has(p.hold.transactionId) && !taken.has(p.charge.transactionId),
  );
  const items = [...others, ...held].sort((a, b) => b.date.localeCompare(a.date));
  return {
    candidates,
    found,
    heldFound,
    capped,
    choices,
    items,
    more: more || (found?.more ?? false) || (heldFound?.more ?? false),
  };
}

export const listTransferProposalsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transfer-proposals",
  operationId: "listTransferProposals",
  summary:
    "«Пари · N»: pairs of a debit and a credit on two own accounts (or two wallets of one account in two currencies — an exchange) within 3 days that look like one transfer, scored 0–100 (at least 55) and one-to-one; the system never marks them itself",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description:
      "The proposals, newest first; «Підтвердити» is POST /v1/transactions/{outflow}/transfer with the inflow, «Не пара» POST /v1/transactions/{outflow}/not-transfer with the inflow",
    schema: z.object({
      items: z.array(proposalSchema),
      /** N of «Пари · N». */
      count: z.number().int(),
      /** Above 0 — there are proposals «Підтвердити всі» takes (IMP-03 FR 33). */
      unambiguous: z.number().int(),
      /** The search looked at its most candidate pairs; older ones come once these are decided. */
      more: z.boolean(),
    }),
  },
  handler: async (_input, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const open = await openProposals(ctx);
    const { candidates, found, heldFound, capped, choices, items, more } = open;
    const scored = capped
      ? [
          ...candidates.map((c) => linkOf(c.outflow, c.inflow, c.score)),
          ...(found?.candidates ?? []).map((c) => linkOf(c.outflow, c.inflow, c.score, true)),
          ...(heldFound?.candidates ?? []).map((c) => linkOf(c.hold, c.charge, c.score)),
        ]
      : [];
    const bare = items.map((p) =>
      capped
        ? {
            ...present(p),
            confidence: shownConfidence(p.confidence, {
              partial: isPartial(p),
              ambiguous: isAmbiguousPair(linkOfProposal(p), scored),
            }),
          }
        : present(p),
    );
    const purchasesOf = (p: BareProposal) =>
      p.pairKind === "refund" ? choices.get(p.inflow.transactionId) : undefined;
    const facts = await sideFacts(
      transferMatchingServices(ctx).sideFacts,
      ctx.principal.householdId,
      bare.flatMap((p) => [
        p.outflow.transactionId,
        p.inflow.transactionId,
        ...(purchasesOf(p) ?? []).map((c) => c.outflow.transactionId),
      ]),
    );
    return {
      items: bare.map((p) => {
        const purchases = purchasesOf(p)?.map((c) => ({
          ...side(c.outflow),
          ...facts(c.outflow.transactionId),
          score: c.score,
          confidence: shownConfidence(confidenceOf(c.score), {
            partial: !c.outflow.amount.plus(c.inflow.amount).isZero(),
            ambiguous: true,
          }),
          evidence: evidence(c.evidence),
        }));
        return {
          ...p,
          outflow: { ...p.outflow, ...facts(p.outflow.transactionId) },
          inflow: { ...p.inflow, ...facts(p.inflow.transactionId) },
          ...(purchases ? { purchases } : {}),
        };
      }),
      count: items.length,
      unambiguous: await unambiguousCount(ctx, open),
      more,
    };
  },
});

const counterpartSchema = sideSchema.extend({
  /** «Опис» of the row: the counterparty and the description as typed or imported; null — none. */
  counterparty: z.string().nullable(),
  description: z.string().nullable(),
  /** The chosen transaction's currency, or another (a currency transfer or an exchange). */
  kind: z.enum(["same-currency", "cross-currency"]).meta({ "x-extensible-enum": true }),
  /**
   * One currency: the credit plus the debit — negative or zero, the fee that becomes an expense «Комісії банку» once
   * paired (FR 24, FR 9); never positive, as a credit above the debit is no candidate. Two currencies: the credit less the
   * debit at the reference `rate` (FR 21, unrounded), null without a rate.
   */
  difference: moneySchema.nullable(),
  /** «Поєднати в пару» (`POST /v1/transactions/{id}/transfer`) accepts the pair; false — it answers `amount_mismatch` (one currency) or `rate_unavailable` (two, no reference rate). */
  markable: z.boolean(),
  /** Two currencies: the reference rate, 1 unit of the debit's currency in the credit's; else, or none known, null. */
  rate: z.object({ rate: z.string(), date: z.string(), source: z.string() }).nullable(),
  /** Two currencies: the debit at `rate`, in the credit's currency (unrounded); else null. */
  converted: moneySchema.nullable(),
  /** FR 21: two currencies — the pair's rate (credit ÷ debit, 18 decimals) next to the reference; else null. */
  bankRate: z.string().nullable(),
});

function counterpart(c: Counterpart): z.input<typeof counterpartSchema> {
  const cross = c.kind === "cross-currency" ? c : null;
  return {
    ...side(c),
    counterparty: c.counterparty,
    description: c.description,
    kind: c.kind,
    difference: c.difference?.toJSON() ?? null,
    markable: c.markable,
    rate: cross?.rate
      ? { rate: cross.rate.rate.toString(), date: cross.rate.date, source: cross.rate.source }
      : null,
    converted: cross?.converted?.toJSON() ?? null,
    bankRate: cross?.bankRate.toFixed() ?? null,
  };
}

/**
 * IMP-03@PoC FR 24 — «Позначити як переказ» in the menu «…» of a transaction's detail (no page «Поєднати вручну»,
 * AC22): the candidates for its other side, nearest in date first, then in amount. A writer's action (`household.data.write`:
 * a viewer, an advisor and a scoped member — 403); another space's transaction — 404 (П-5). Behind the release flag and
 * feature key `transactions.transfers`; no plan limit.
 */
export const listTransferCounterpartsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transactions/{transactionId}/transfer-candidates",
  operationId: "listTransferCounterparts",
  summary:
    "«Позначити як переказ»: the free transactions of the opposite direction on other own accounts within 7 days before or after, in the same currency a credit not above the debit, at most 5 % of the amount below it (another currency — any amount), for «Поєднати в пару» (IMP-03 FR 24)",
  access: { permission: "household.data.write", feature: FEATURE },
  request: { params: z.object({ transactionId: z.uuid() }) },
  response: {
    status: 200,
    description:
      "The transaction and its candidates; «Поєднати в пару» is POST /v1/transactions/{transactionId}/transfer with the chosen one as `counterpartId`. Empty `items`: «Немає транзакцій для пари в межах 7 днів до або після і 5 % суми»",
    schema: z.object({
      transaction: sideSchema,
      items: z.array(counterpartSchema),
      /** The list shows its 50 nearest; there are more. */
      more: z.boolean(),
    }),
  },
  handler: async ({ params }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const { deps } = transferMatchingServices(ctx);
    const result = await listCounterparts(deps, ctx.principal.householdId, params.transactionId);
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "invalid")
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: result.issues.map((issue) => ({ in: "path" as const, path: "transactionId", issue })),
      });
    return { transaction: side(result.transaction), items: result.items.map(counterpart), more: result.more };
  },
});

const oneSidedWiring = (ctx: Parameters<typeof transferMatchingServices>[0]) => {
  const services = transferMatchingServices(ctx);
  if (services.oneSided === null) throw new ApiProblem("INTERNAL");
  return { deps: services.deps, oneSided: services.oneSided };
};

const listedSideSchema = sideSchema.extend({
  /** «Опис» of the row: the counterparty and the description as typed or imported; null — none. */
  counterparty: z.string().nullable(),
  description: z.string().nullable(),
});

const listedSide = (s: OneSidedSide | ConfirmedPair["outflow"]): z.input<typeof listedSideSchema> => ({
  ...side(s),
  counterparty: s.counterparty,
  description: s.description,
});

/**
 * IMP-03@PoC FR 18, FR 22 (row 242) — «Пари → Односторонні · N»: the one-sided transfers still free — flagged by the
 * system (FR 14: «переказ» to an own account with no pair for 4 days; FR 15: a card payment) or marked «Це переказ».
 * «Це переказ» / «Це не переказ» is PUT /v1/transactions/{transactionId}/one-sided-transfer. The same rights as
 * «Пари · N» (a scoped member: 404).
 */
export const listOneSidedTransfersRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/one-sided-transfers",
  operationId: "listOneSidedTransfers",
  summary:
    "«Односторонні · N»: transactions whose other side is on an account outside Willowsum — flagged (they still count as usual) or marked «Це переказ» (neither income nor expense), newest first (IMP-03 FR 14, FR 18, FR 22)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "The one-sided transfers, newest first, at most 200; `count` — all of them",
    schema: z.object({
      items: z.array(
        listedSideSchema.extend({
          /** `flagged` — «односторонній переказ», counted as usual; `marked` — «Це переказ». */
          state: z.enum(["flagged", "marked"]),
          /** Why it was flagged: `transfer-words`, `own-account-words`, `card-payment`, `category-rule` (a rule «категорія „Переказ“», BUD-21 FR 16; extensible); empty — by hand. */
          evidence: z.array(z.string()),
        }),
      ),
      /** N of «Односторонні · N». */
      count: z.number().int(),
    }),
  },
  handler: async (_input, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { oneSided } = oneSidedWiring(ctx);
    const { items, count } = await oneSided.oneSided(ctx.principal.householdId, PAIR_LIST_MAX);
    return {
      items: items.map((t) => ({ ...listedSide(t), state: t.state, evidence: [...t.evidence] })),
      count,
    };
  },
});

/**
 * IMP-03@PoC FR 18, FR 20, FR 21 (row 242) — «Пари → Підтверджені · N»: the confirmed pairs (transfers between own
 * accounts, exchanges, refund pairs and hold pairs), with the fee or the currency difference the budget counts and its category. «Роз'єднати» is
 * DELETE /v1/transactions/{transactionId}/transfer; «Змінити категорію» PUT …/transfer/fee-category.
 */
export const listConfirmedTransfersRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transfer-pairs",
  operationId: "listConfirmedTransfers",
  summary:
    "«Підтверджені · N»: the confirmed pairs — neither income nor expense — with the fee or currency difference and its category, newest first (IMP-03 FR 18, FR 20, FR 21)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description:
      "The confirmed pairs, newest first (by the earlier side), at most 200; `count` — all of them",
    schema: z.object({
      items: z.array(
        z.object({
          /**
           * What «Роз'єднати» takes: the transfer's id (`DELETE /v1/transactions/{id}/transfer`), the refund's
           * (`DELETE /v1/refund-pairs/{id}`) or the hold's (`DELETE /v1/hold-pairs/{id}`) by `pairKind`.
           */
          id: z.uuid(),
          /**
           * IMP-03@PoC FR 18: `transfer` and `exchange` as before; `refund` (`outflow` the purchase, `inflow` its refund)
           * and `hold` (`outflow` the hold, hidden by its pair, `inflow` its charge) — `fee`, `currencyDifference`, `rate`
           * and `feeCategoryId` are null for them.
           */
          pairKind: z.enum(["transfer", "exchange", "refund", "hold"]).meta({ "x-extensible-enum": true }),
          outflow: pairSideSchema,
          inflow: pairSideSchema,
          /** IMP-03@PoC FR 29: the system joined the pair («Очевидна пара»). */
          joinedBySystem: z.boolean(),
          /** Edge case 1: the earlier side's date. */
          date: z.string(),
          kind: z
            .enum(["same-currency", "cross-currency", "refund", "hold"])
            .meta({ "x-extensible-enum": true }),
          /** One currency: the fee (negative), an expense of `feeCategoryId`; null — none or two currencies. */
          fee: moneySchema.nullable(),
          /** Two currencies: the credit less the debit at `rate` (a loss negative, a gain positive); else null. */
          currencyDifference: moneySchema.nullable(),
          /** Two currencies: 1 unit of the inflow's currency in the outflow's, the official rate kept when marked. */
          rate: z.object({ rate: z.string(), date: z.string(), source: z.string() }).nullable(),
          /** FR 21: the category the budget counts the fee or difference in; null — «Комісії банку». */
          feeCategoryId: z.uuid().nullable(),
        }),
      ),
      /** N of «Підтверджені · N». */
      count: z.number().int(),
    }),
  },
  handler: async (_input, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { oneSided } = oneSidedWiring(ctx);
    const householdId = ctx.principal.householdId;
    const { items, count } = await oneSided.confirmed(householdId, PAIR_LIST_MAX);
    // IMP-03@PoC FR 18: the confirmed refund and hold pairs are in the same list, newest first.
    const { refunds, holds } = transferMatchingServices(ctx);
    const more = await ctx.inHousehold((q) =>
      listConfirmedRefundAndHoldPairs(
        { refunds, holds },
        { refunds: refundTx(q), holds: holdTx(q) },
        householdId,
        PAIR_LIST_MAX,
      ),
    );
    const facts = await sideFacts(
      transferMatchingServices(ctx).sideFacts,
      householdId,
      [...items, ...more.items].flatMap((p) => [p.outflow.transactionId, p.inflow.transactionId]),
    );
    const pairSide = (s: OneSidedSide | ConfirmedPair["outflow"]) => ({
      ...side(s),
      ...facts(s.transactionId, s),
    });
    const transfers = items.map((p) => {
      const cross = p.outflow.amount.currency !== p.inflow.amount.currency;
      return {
        id: p.id,
        pairKind:
          cross && p.outflow.accountId === p.inflow.accountId ? ("exchange" as const) : ("transfer" as const),
        outflow: pairSide(p.outflow),
        inflow: pairSide(p.inflow),
        joinedBySystem: p.joinedBySystem,
        date: p.date,
        kind: cross ? ("cross-currency" as const) : ("same-currency" as const),
        fee: !cross && p.difference ? p.difference.amount.toJSON() : null,
        currencyDifference: cross && p.difference ? p.difference.amount.toJSON() : null,
        rate: p.rate && { rate: p.rate.rate.toString(), date: p.rate.date, source: p.rate.source },
        feeCategoryId: p.feeCategoryId,
      };
    });
    const added = more.items.map((p) => ({
      id: p.id,
      pairKind: p.pairKind,
      outflow: pairSide(p.outflow),
      inflow: pairSide(p.inflow),
      joinedBySystem: p.joinedBySystem,
      date: p.date,
      kind: p.pairKind,
      fee: null,
      currencyDifference: null,
      rate: null,
      feeCategoryId: null,
    }));
    return {
      items: [...transfers, ...added].sort((a, b) => b.date.localeCompare(a.date)).slice(0, PAIR_LIST_MAX),
      count: count + more.count,
    };
  },
});

/**
 * IMP-03@PoC FR 18, FR 23 (row 242) — «Шукати пари знову»: the search over every free transaction of the space runs
 * again — the proposals are found anew and the one-sided transfers that are one now get the flag (FR 14, FR 15; each
 * with its audit entry). Nothing is marked or confirmed (FR 8). A writer's action (it flags): a viewer, an advisor and a
 * scoped member — 403.
 */
export const searchTransferPairsRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/transfer-proposals/search",
  operationId: "searchTransferPairs",
  summary:
    "«Шукати пари знову»: the pairs are searched for again over every free transaction, the obvious ones confirmed by the system (behind its flag) and the one-sided transfers flagged (IMP-03 FR 8, FR 14, FR 23, FR 28)",
  access: { permission: "household.data.write", feature: FEATURE },
  response: {
    status: 200,
    description:
      "How many proposals there are now (N of «Пари · N») and how many transactions this search flagged",
    schema: z.object({
      count: z.number().int(),
      more: z.boolean(),
      /** Flagged «односторонній переказ» by this search. */
      flagged: z.number().int(),
      /** IMP-03@PoC FR 28: the obvious pairs this search confirmed by itself; absent with its flag off. */
      joined: z.number().int().optional(),
    }),
  },
  handler: async (_input, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const { deps, oneSided } = oneSidedWiring(ctx);
    const { obvious } = transferMatchingServices(ctx);
    const searched = await searchPairsAgain(
      deps,
      oneSided,
      ctx.principal.householdId,
      ctx.principal.userId,
      obvious,
    );
    const open = await openProposals(ctx);
    return { ...searched, count: open.items.length, more: open.more };
  },
});

const refundPairSchema = z.object({
  purchaseId: z.uuid(),
  refundId: z.uuid(),
});

function refundWiring(ctx: Parameters<typeof transferMatchingServices>[0]) {
  const { refunds } = transferMatchingServices(ctx);
  if (refunds === null) throw new ApiProblem("INTERNAL");
  return refunds;
}

/**
 * IMP-03@PoC FR 10, AC8 (refund part) — «Підтвердити» a «повернення» pair of «Пропозиції»: the refund is not income and
 * takes the purchase's category if it had an income category or none (else keeps its own); the ledger does not change.
 * A writer's action (`household.data.write`: a viewer, an advisor and a scoped member — 403); another space's transaction
 * — 404 (П-5). Behind the release flag and feature key `transactions.transfers`; no plan limit.
 */
export const confirmRefundPairRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/refund-pairs",
  operationId: "confirmRefundPair",
  summary:
    "«Підтвердити» a refund pair: the purchase and its refund (the same account, currency and merchant, the amount not above, within 120 days); the refund takes the purchase's category if it had an income category or none (IMP-03 FR 10)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  request: { body: refundPairSchema.strict() },
  response: {
    status: 201,
    description: "The pair is confirmed",
    schema: refundPairSchema.extend({
      /** The refund took the purchase's category (it had an income category or none, and the purchase has one). */
      categoryTaken: z.boolean(),
    }),
  },
  handler: async ({ body }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const deps = refundWiring(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) => confirmRefund(deps, refundTx(q), caller, body));
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "invalid")
      throw new ApiProblem("VALIDATION_FAILED", {
        errors: [{ in: "body" as const, path: "refundId", issue: result.issue }],
      });
    return { purchaseId: result.purchaseId, refundId: result.refundId, categoryTaken: result.categoryTaken };
  },
});

/** IMP-03@PoC FR 10 «Роз'єднати» a refund pair: the pair goes and the refund's previous category is restored. */
export const unpairRefundRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/refund-pairs/{refundId}",
  operationId: "unpairRefund",
  summary:
    "«Роз'єднати» a refund pair: the refund's previous category is restored unless it was changed since (IMP-03 FR 10)",
  access: { permission: "household.data.write", feature: FEATURE },
  request: { params: z.object({ refundId: z.uuid() }) },
  response: {
    status: 200,
    description: "The pair is removed",
    schema: refundPairSchema.extend({ categoryRestored: z.boolean() }),
  },
  handler: async ({ params }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const deps = refundWiring(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) => unpairRefund(deps, refundTx(q), caller, params.refundId));
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    return {
      purchaseId: result.purchaseId,
      refundId: result.refundId,
      categoryRestored: result.categoryRestored,
    };
  },
});

const holdPairSchema = z.object({
  holdId: z.uuid(),
  chargeId: z.uuid(),
});

function holdWiring(ctx: Parameters<typeof transferMatchingServices>[0]) {
  const { holds } = transferMatchingServices(ctx);
  if (holds === null) throw new ApiProblem("INTERNAL");
  return holds;
}

/**
 * IMP-03@PoC FR 11, AC7 (hold part) — «Підтвердити» a «холд → списання» pair of «Пропозиції»: the hold (a pending debit) is
 * hidden (a bank-synced one too — nothing is deleted); the ledger does not change. A writer's action
 * (`household.data.write`: a viewer, an advisor and a scoped member — 403); another space's transaction — 404 (П-5).
 * Behind the release flag and feature key `transactions.transfers`; no plan limit.
 */
export const confirmHoldPairRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/hold-pairs",
  operationId: "confirmHoldPair",
  summary:
    "«Підтвердити» a hold pair: the pending hold and its final charge (the same account, currency and merchant, within 10 days, the amount within 40 %); the hold is hidden (IMP-03 FR 11)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  request: { body: holdPairSchema.strict() },
  response: { status: 201, description: "The pair is confirmed and the hold hidden", schema: holdPairSchema },
  handler: async ({ body }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const deps = holdWiring(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    // A refusal is thrown inside the transaction, so a pair row inserted before the hold could not be hidden
    // (`not_settled`) is rolled back with it, never committed without its effect and its audit entry.
    const result = await ctx.inHousehold(async (q) => {
      const r = await confirmHold(deps, holdTx(q), caller, body);
      if (r.kind === "not-found") throw new ApiProblem("NOT_FOUND");
      if (r.kind === "invalid")
        throw new ApiProblem("VALIDATION_FAILED", {
          errors: [{ in: "body" as const, path: "holdId", issue: r.issue }],
        });
      return r;
    });
    return { holdId: result.holdId, chargeId: result.chargeId };
  },
});

/** IMP-03@PoC FR 11 «Роз'єднати» a hold pair: the pair goes and the hold is shown again. */
export const unpairHoldRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/hold-pairs/{holdId}",
  operationId: "unpairHold",
  summary: "«Роз'єднати» a hold pair: the hold is shown again (IMP-03 FR 11)",
  access: { permission: "household.data.write", feature: FEATURE },
  request: { params: z.object({ holdId: z.uuid() }) },
  response: {
    status: 200,
    description: "The pair is removed",
    schema: holdPairSchema.extend({ holdRestored: z.boolean() }),
  },
  handler: async ({ params }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const deps = holdWiring(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) => unpairHold(deps, holdTx(q), caller, params.holdId));
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    return { holdId: result.holdId, chargeId: result.chargeId, holdRestored: result.holdRestored };
  },
});

/**
 * IMP-03@PoC FR 10, FR 12, FR 19 «Не пара» for a «повернення» proposal: the pair is never proposed again, even after
 * «Роз'єднати»; nothing else changes. The same rights, flag and checks as «Підтвердити» (a viewer, an advisor and a
 * scoped member — 403; another space's transaction — 404, П-5). Twice: nothing changes.
 */
export const dismissRefundPairRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/refund-pairs/dismiss",
  operationId: "dismissRefundPair",
  summary:
    "«Не пара» for a refund proposal: the purchase and its refund are never proposed as a pair again, even after «Роз'єднати» (IMP-03 FR 10, FR 12)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  request: { body: refundPairSchema.strict() },
  response: { status: 200, description: "The pair is dismissed", schema: refundPairSchema },
  handler: async ({ body }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const deps = refundWiring(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    // A refusal is thrown inside the transaction so nothing stays stored.
    return ctx.inHousehold(async (q) => {
      const r = await dismissRefund(deps, refundTx(q), caller, body);
      if (r.kind === "not-found") throw new ApiProblem("NOT_FOUND");
      if (r.kind === "invalid")
        throw new ApiProblem("VALIDATION_FAILED", {
          errors: [{ in: "body" as const, path: "refundId", issue: r.issue }],
        });
      return { purchaseId: r.purchaseId, refundId: r.refundId };
    });
  },
});

/** IMP-03@PoC FR 11, FR 12, FR 19 «Не пара» for a «холд → списання» proposal: never proposed again; the hold stays shown. */
export const dismissHoldPairRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/hold-pairs/dismiss",
  operationId: "dismissHoldPair",
  summary:
    "«Не пара» for a hold proposal: the hold and its charge are never proposed as a pair again, even after «Роз'єднати»; the hold stays shown (IMP-03 FR 11, FR 12)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  request: { body: holdPairSchema.strict() },
  response: { status: 200, description: "The pair is dismissed", schema: holdPairSchema },
  handler: async ({ body }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const deps = holdWiring(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    return ctx.inHousehold(async (q) => {
      const r = await dismissHold(deps, holdTx(q), caller, body);
      if (r.kind === "not-found") throw new ApiProblem("NOT_FOUND");
      if (r.kind === "invalid")
        throw new ApiProblem("VALIDATION_FAILED", {
          errors: [{ in: "body" as const, path: "holdId", issue: r.issue }],
        });
      return { holdId: r.holdId, chargeId: r.chargeId };
    });
  },
});

const calendarDay = z.iso.date();
const unsignedAmount = z
  .string()
  .regex(/^\d{1,20}(?:\.\d{1,18})?$/)
  .meta({ description: "An amount without its sign, e.g. 1900.00" });

/**
 * IMP-03@import FR 2, FR 24, AC24 — one half of «Поєднати вручну»: «Звідки · списання» (`direction=outflow`) or «Куди ·
 * надходження» (`inflow`) lists only the free transactions of its direction — never a side of a transfer or of a
 * confirmed refund or hold pair, never one marked «Це переказ». «Поєднати в пару» is POST
 * /v1/transactions/{transactionId}/transfer (at most 30 days between the sides, both free again under the rows' locks).
 * A writer's action, as «Поєднати в пару» (`household.data.write`: a viewer, an advisor and a scoped member — 403); the
 * space is the session's (П-5), so another space's transactions are in no half.
 */
export const listManualPairSidesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/transfer-pairs/manual-sides",
  operationId: "listManualPairSides",
  summary:
    "«Поєднати вручну»: the free debits («Звідки · списання») or the free credits («Куди · надходження») of the space by the half's own filters — period, accounts, amount, text (IMP-03 FR 24, AC24)",
  access: { permission: "household.data.write", feature: FEATURE },
  request: {
    query: z.object({
      direction: z.enum(["outflow", "inflow"]),
      /** «Період»: from this day, inclusive; absent — any. */
      from: calendarDay.optional(),
      /** «Період»: to this day, inclusive; absent — any. */
      to: calendarDay.optional(),
      /** «Рахунки» (repeatable); absent — all. */
      accountId: z.union([z.uuid(), z.array(z.uuid()).max(100)]).optional(),
      /** «Сума» «від», without sign. */
      amountFrom: unsignedAmount.optional(),
      /** «Сума» «до», without sign. */
      amountTo: unsignedAmount.optional(),
      /**
       * FR 24's preset «Сума» after a debit is chosen: only the rows in this currency are held to the range; the rows in
       * other currencies stay. Absent — the range holds for every row.
       */
      amountCurrency: z
        .string()
        .regex(/^[A-Z]{3}$/)
        .optional(),
      /** The half's search: the text in the counterparty or the description, any case. */
      search: z.string().max(200).optional(),
    }),
  },
  response: {
    status: 200,
    description: `The half's free transactions, newest first, at most ${MANUAL_SIDES_MAX}`,
    schema: z.object({
      items: z.array(listedSideSchema),
      /** There are more than the list shows: the half's filters narrow them. */
      more: z.boolean(),
    }),
  },
  handler: async ({ query }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("FORBIDDEN");
    const { deps } = transferMatchingServices(ctx);
    const accountIds =
      query.accountId === undefined
        ? undefined
        : typeof query.accountId === "string"
          ? [query.accountId]
          : query.accountId;
    const { items, more } = await listManualSides(deps, ctx.principal.householdId, {
      direction: query.direction,
      from: query.from,
      to: query.to,
      accountIds,
      amountFrom: query.amountFrom,
      amountTo: query.amountTo,
      amountCurrency: query.amountCurrency,
      search: query.search,
    });
    return { items: items.map(listedSide), more };
  },
});

/**
 * IMP-03 FR 34: «за всіма її елементами» — the most a total looks at, far above a space's size; the lists stop at
 * their own limits (500 candidate pairs, 200 rows).
 */
const TOTAL_MAX = 100_000;

type Part = "proposals" | "one-sided" | "confirmed";

/** The operations each sum of a part takes, within the caller's space. */
async function countedOf(
  ctx: ProtectedContext,
  part: Part,
  /** FR 34, AC50: the sum of a selection — the ticked proposals' ids or one-sided transactions; absent — all. */
  only?: ReadonlySet<string>,
): Promise<readonly (readonly ["all" | "out" | "in", readonly CountedOperation[]])[]> {
  if (part === "proposals") {
    const views = proposalViews(await openProposals(ctx, TOTAL_MAX));
    return [["all", views.filter((v) => only?.has(v.id) ?? true).map((v) => v.counted)]];
  }
  const { oneSided } = oneSidedWiring(ctx);
  const householdId = ctx.principal.householdId;
  if (part === "one-sided") {
    const all = await oneSided.oneSided(householdId, TOTAL_MAX);
    const items = all.items.filter((t) => only?.has(t.transactionId) ?? true);
    return [
      ["out", items.filter((t) => t.amount.isNegative())],
      ["in", items.filter((t) => !t.amount.isNegative())],
    ];
  }
  const transfers = await oneSided.confirmed(householdId, TOTAL_MAX);
  const { refunds, holds } = transferMatchingServices(ctx);
  const others = await ctx.inHousehold((q) =>
    listConfirmedRefundAndHoldPairs(
      { refunds, holds },
      { refunds: refundTx(q), holds: holdTx(q) },
      householdId,
      TOTAL_MAX,
    ),
  );
  return [
    [
      "all",
      [
        ...transfers.items.map((p) => countedOfConfirmed({ ...p, pairKind: "transfer" })),
        ...others.items.map(countedOfConfirmed),
      ],
    ],
  ];
}

const summarySchema = z.object({
  currency: z.string(),
  entries: z.array(
    z.object({
      direction: z.enum(["all", "out", "in"]),
      /** Null — no operation has a rate. */
      amount: moneySchema.nullable(),
      /** Some amount was converted at the rate of another date than the operation's. */
      approximate: z.boolean(),
      /** Operations left out of `amount`: their currency has no rate. */
      withoutRateCount: z.number().int(),
      /** Operations of this sum, the ones left out among them. */
      count: z.number().int(),
    }),
  ),
});

async function summaryOf(totals: ReportingTotals, counted: Awaited<ReturnType<typeof countedOf>>) {
  const entries = await Promise.all(
    counted.map(async ([direction, operations]) => ({
      direction,
      ...(await sumOfOperations(totals, operations)),
    })),
  );
  return {
    currency: entries[0]!.currency,
    entries: entries.map(({ direction, amount, approximate, withoutRateCount, count }) => ({
      direction,
      amount: amount?.toJSON() ?? null,
      approximate,
      withoutRateCount,
      count,
    })),
  };
}

export const getPairSummaryRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/pair-totals",
  operationId: "getPairSummary",
  summary:
    "«Загальна сума» of a part of «Пари» in the reporting currency, over all its open elements: a transfer or an exchange counts the sent amount, a refund the refunded one, a hold the charge; an operation counts once (IMP-03 FR 34)",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { query: z.object({ part: z.enum(["proposals", "one-sided", "confirmed"]) }) },
  response: {
    status: 200,
    description:
      "One sum `all`; for `one-sided` two: `out` (money out) and `in` (money in). Amounts are unsigned and unrounded",
    schema: summarySchema,
  },
  handler: async ({ query }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { totals } = transferMatchingServices(ctx);
    if (totals === null) throw new ApiProblem("INTERNAL");
    return summaryOf(totals, await countedOf(ctx, query.part));
  },
});

export const sumPairSelectionRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/pair-totals/selection",
  operationId: "sumPairSelection",
  summary:
    "The sum of the ticked elements of «Пропозиції» or «Односторонні» by the rules of the part's total (IMP-03 FR 34, AC50). `ids`: a proposal's second transaction (`inflow.transactionId`), a one-sided transfer's `transactionId`; an unknown id adds nothing. Reads only",
  access: { permission: "household.data.read", feature: FEATURE },
  request: {
    body: z.strictObject({
      part: z.enum(["proposals", "one-sided"]),
      ids: z.array(z.uuid()).min(1).max(BULK_ITEMS_MAX),
    }),
  },
  response: {
    status: 200,
    description: "The sums, as those of GET /v1/pair-totals",
    // Not «entries»: the API names no journal entry (FIN-04 FR 8).
    schema: z.object({ currency: z.string(), results: summarySchema.shape.entries }),
  },
  handler: async ({ body }, ctx) => {
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { totals } = transferMatchingServices(ctx);
    if (totals === null) throw new ApiProblem("INTERNAL");
    const only = new Set(body.ids.map((id) => id.toLowerCase()));
    const { currency, entries } = await summaryOf(totals, await countedOf(ctx, body.part, only));
    return { currency, results: entries };
  },
});

export const transferMatchingRoutes = [
  confirmRefundPairRoute,
  unpairRefundRoute,
  dismissRefundPairRoute,
  confirmHoldPairRoute,
  dismissHoldPairRoute,
  unpairHoldRoute,
  listTransferProposalsRoute,
  listTransferCounterpartsRoute,
  listOneSidedTransfersRoute,
  listConfirmedTransfersRoute,
  getPairSummaryRoute,
  sumPairSelectionRoute,
  searchTransferPairsRoute,
  listManualPairSidesRoute,
];
