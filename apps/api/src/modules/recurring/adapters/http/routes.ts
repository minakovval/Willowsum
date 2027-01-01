import { isCalendarDate } from "@willowsum/domain-kernel";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import {
  checkReferences,
  confirmProposal,
  createPayment,
  currentAmount,
  type Decisions,
  GONE,
  holdPayment,
  keepPayment,
  listProposals,
  nextPaymentDate,
  recordAmounts,
  rejectProposal,
  settleCharge,
  skipCharge,
  trackSpace,
  updatePayment,
  type ChargeOutcome,
  type Proposal,
  type Proposals,
  type RecurringHandOff,
  type HoldRequest,
  type SpaceTracking,
  type StoredHold,
  type StoredPayment,
} from "../../application/index.ts";
import {
  CHARGE_STATUSES,
  checkPayment,
  HOLD_KINDS,
  HOLD_STATES,
  MAX_PAUSE_DAYS,
  addDays,
  FREQUENCIES,
  PAYMENT_STATES,
  type AmountChange,
  type TrackedCharge,
  type Tracking,
  NAME_MAX,
  parsePositiveAmount,
  PAYMENT_TYPES,
  type PaymentFields,
  type PaymentInput,
  type PaymentIssue,
} from "../../domain/index.ts";
import { recurringTx } from "../db/store.ts";
import { listRecurringCalendarRoute, listRecurringMonthRoute } from "./calendar.ts";
import { handOffNow, recurringServices } from "./services.ts";

/**
 * Regular payments on the page «Регулярні платежі» (BUD-07@PoC FR 1–6; wave 2 row 25, the server): the proposals found
 * in the space's last 430 days of transactions (FR 1–3; a series with an old latest charge is not proposed, FR 2), a
 * proposal confirmed with edits or rejected «Не регулярний» (FR 4), a payment added by hand (FR 6), and the payments.
 * The space is the session's (П-5): another space's records are «not found». A scoped member: «Транзакції», which the
 * proposals are made of, are closed by the visibility policy's default — not found on reads; changes need
 * `household.data.write`. Behind the release flag `recurring.payments` (ships off) under the feature key of the same
 * name; no plan limit (BUD-07 «Ліміти плану»: no plans in this release).
 */
const MODULE = "recurring";
const FEATURE = "recurring.payments";
const BODY_LIMIT = 4 * 1024;

const moneySchema = z.object({ amount: z.string(), currency: z.string() });
const moneyInput = z
  .object({
    amount: z
      .string()
      .max(48)
      .meta({ description: "A plain positive decimal, at most the currency's minor units" }),
    currency: z.string().max(10).meta({ description: "ISO 4217 code" }),
  })
  .strict();
const isoDate = z.string().max(10).meta({ description: "YYYY-MM-DD" });

const proposalSchema = z.object({
  /** The series' key: stable while its first charge is in the analysed window. */
  key: z.string(),
  /** FR 1: the merchant — the one the counterparty shows (module merchants, merges included). */
  merchant: z.object({ id: z.uuid(), name: z.string() }),
  /** FR 6 «тип»: «витрата» (expense) or «дохід» (income). */
  type: z.enum(PAYMENT_TYPES),
  /** FR 2: «тиждень, 2 тижні, місяць, квартал, рік». */
  frequency: z.enum(FREQUENCIES),
  /** FR 3: «змінна» — expected amount = the average of the last 3 charges. */
  variable: z.boolean(),
  /** FR 4 «очікувану суму»: positive; the type gives its direction. */
  expectedAmount: moneySchema,
  /** FR 4 «дату»: the next date of the schedule anchored at the latest charge (`YYYY-MM-DD`, on or after today). */
  nextDate: z.string(),
  /** FR 6 «дата прив'язки» a confirmation takes by default: the charge the schedule is counted from. */
  anchorDate: z.string(),
  /** The latest charge's date. */
  lastDate: z.string(),
  /** The account of the latest charge («рахунок списання»). */
  accountId: z.uuid(),
  /** The charges of the series, oldest first. */
  transactionIds: z.array(z.uuid()),
  /**
   * `current` — the series is still charging (FR 2); `history` — it is older, but its account's transactions broke off
   * where the next charge was due (EC6), so whether the payment goes on is not known.
   */
  origin: z.enum(["current", "history"]).meta({ "x-extensible-enum": true }),
  /** For `history`, the day the account's transactions end; null for `current`. */
  dataEndsOn: z.string().nullable(),
});

const presentProposal = (p: Proposal): z.input<typeof proposalSchema> => ({
  key: p.key,
  merchant: p.merchant,
  type: p.type,
  frequency: p.frequency,
  variable: p.variable,
  expectedAmount: p.expectedAmount.toJSON(),
  nextDate: p.nextDate,
  anchorDate: p.anchorDate,
  lastDate: p.lastDate,
  accountId: p.accountId,
  transactionIds: [...p.transactionIds],
  origin: p.origin,
  dataEndsOn: p.dataEndsOn,
});

/** FR 6: the fields of a payment; on a confirmation each is optional and the proposal's value is the default. */
const paymentFields = {
  name: z.string().max(NAME_MAX * 4),
  /** The expected amount, positive; `type` gives its direction. */
  amount: moneyInput,
  frequency: z.enum(FREQUENCIES),
  /** «Дата прив'язки»: the schedule is counted from it; a day the month lacks is its last day. */
  anchorDate: isoDate,
  /** A category of the space's tree of the payment's type. */
  categoryId: z.uuid().nullable().optional(),
  /** «Рахунок списання»: an account of the space, not closed, not a «Кредит» (FR 16). */
  accountId: z.uuid().nullable().optional(),
  /** «Дата завершення»: not before the anchor date. */
  endDate: isoDate.nullable().optional(),
  type: z.enum(PAYMENT_TYPES),
  /** «Підписка». */
  subscription: z.boolean().optional(),
  /** «Змінна сума». */
  variable: z.boolean().optional(),
};

const paymentSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  type: z.enum(PAYMENT_TYPES),
  frequency: z.enum(FREQUENCIES),
  expectedAmount: moneySchema,
  anchorDate: z.string(),
  /** The next date of the schedule on or after today; null once the end date has passed. */
  nextDate: z.string().nullable(),
  endDate: z.string().nullable(),
  categoryId: z.uuid().nullable(),
  accountId: z.uuid().nullable(),
  subscription: z.boolean(),
  variable: z.boolean(),
  /** The merchant of the confirmed proposal; null for a payment added by hand. */
  merchantId: z.uuid().nullable(),
  /** `proposal` — a confirmed proposal (FR 4); `manual` — «Додати вручну» (FR 6). */
  source: z.enum(["proposal", "manual"]),
  createdOn: z.string(),
  version: z.number().int(),
  /**
   * FR 13: «Призупинити» (`pause`) and «Позначити скасованим» (`cancel`, from the first day of its month) — spans of the
   * schedule whose charges without a payment are not shown nor in «Можна витратити»; `until` null — until «Відновити».
   * Oldest first.
   */
  holds: z.array(
    z.object({
      kind: z.enum(HOLD_KINDS).meta({ "x-extensible-enum": true }),
      from: z.string(),
      until: z.string().nullable(),
    }),
  ),
});

const presentPayment = (
  p: StoredPayment,
  today: string,
  holds: readonly StoredHold[] = [],
): z.input<typeof paymentSchema> => ({
  id: p.id,
  name: p.name,
  type: p.type,
  frequency: p.frequency,
  expectedAmount: currentAmount(p).toJSON(),
  anchorDate: p.anchorDate,
  nextDate: nextPaymentDate(p, today, holds),
  endDate: p.endDate,
  categoryId: p.categoryId,
  accountId: p.accountId,
  subscription: p.subscription,
  variable: p.variable,
  merchantId: p.merchantId,
  source: p.source,
  createdOn: p.createdOn,
  version: p.version,
  holds: holds.map((h) => ({ kind: h.kind, from: h.from, until: h.until })),
});

/** FR 13: the payment's own holds, oldest first. */
const holdsOf = (all: readonly StoredHold[], paymentId: string) =>
  all.filter((h) => h.paymentId === paymentId);

const rejectionSchema = z.object({
  id: z.uuid(),
  merchantId: z.uuid(),
  type: z.enum(PAYMENT_TYPES),
  frequency: z.enum(FREQUENCIES),
  variable: z.boolean(),
  expectedAmount: moneySchema,
  /** The charges of the rejected series: while any of them is analysed, the series is never proposed again. */
  transactionIds: z.array(z.uuid()),
  createdOn: z.string(),
});

/** Scoped members: «Транзакції» are closed by the visibility policy's default (00-general «Область доступу»). */
function refuseScoped(ctx: { principal: { scoped: boolean } }): void {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
}

const caller = (ctx: ProtectedContext) => ({
  householdId: ctx.principal.householdId,
  accountId: ctx.principal.userId,
});

function invalid(issues: readonly PaymentIssue[]): never {
  throw new ApiProblem("VALIDATION_FAILED", {
    errors: issues.map((i) => ({ in: "body" as const, path: i.field, issue: i.issue })),
  });
}

/**
 * FR 6: the fields checked (an HRK amount only before 2023-01-01 in the space's today, ACC-06@accounts AC6), then the
 * category and the account against the space's tree and accounts.
 */
async function fieldsOf(ctx: ProtectedContext, input: PaymentInput): Promise<PaymentFields> {
  const { payments } = recurringServices(ctx);
  const checked = checkPayment(input, await payments.today(ctx.principal.householdId));
  if (checked.kind === "invalid") invalid(checked.issues);
  const issues = await checkReferences(payments, ctx.principal.householdId, checked.fields);
  if (issues.length > 0) invalid(issues);
  return checked.fields;
}

/**
 * FR 23: the fields sent over the stored ones, checked as FR 6 does; only what changes is asked of again — an account
 * closed since, or a currency withdrawn since, does not stop another field's change.
 */
async function editedFieldsOf(
  ctx: ProtectedContext,
  stored: StoredPayment,
  sent: { [K in keyof PaymentInput]?: PaymentInput[K] | undefined },
): Promise<PaymentFields> {
  const { payments } = recurringServices(ctx);
  const shown = currentAmount(stored);
  const given = Object.fromEntries(Object.entries(sent).filter(([, v]) => v !== undefined));
  const input: PaymentInput = {
    name: stored.name,
    amount: shown.toJSON(),
    frequency: stored.frequency,
    anchorDate: stored.anchorDate,
    categoryId: stored.categoryId,
    accountId: stored.accountId,
    endDate: stored.endDate,
    type: stored.type,
    subscription: stored.subscription,
    variable: stored.variable,
    ...given,
  };
  const keptAmount =
    input.anchorDate === stored.anchorDate &&
    input.amount.currency === shown.currency &&
    parsePositiveAmount(input.amount.amount, input.amount.currency)?.equals(shown) === true;
  const checked = checkPayment(input, await payments.today(ctx.principal.householdId), { keptAmount });
  if (checked.kind === "invalid") invalid(checked.issues);
  const { fields } = checked;
  const retyped = fields.type !== stored.type;
  const issues = await checkReferences(payments, ctx.principal.householdId, {
    type: fields.type,
    categoryId: retyped || fields.categoryId !== stored.categoryId ? fields.categoryId : null,
    accountId: fields.accountId !== stored.accountId ? fields.accountId : null,
  });
  if (issues.length > 0) invalid(issues);
  return fields;
}

/** FR 1–4: the proposals offered now — the analysis filtered by the space's payments and rejected series. */
async function offered(ctx: ProtectedContext, decided?: Decisions): Promise<Proposals> {
  const { deps } = recurringServices(ctx);
  const householdId = ctx.principal.householdId;
  return listProposals(
    deps,
    householdId,
    decided ?? (await ctx.inHousehold((q) => recurringTx(q).decisions(householdId))),
  );
}

/**
 * A key offered now. Not offered: «не знайдено» (BUD-07 AC9, #328 item 2) when the space never decided on its merchant
 * — another space's key reads the same as an unknown one — else 409 `RECURRING_PROPOSAL_GONE` (decided or changed).
 */
async function proposalOf(ctx: ProtectedContext, key: string): Promise<Proposal> {
  const householdId = ctx.principal.householdId;
  const decided = await ctx.inHousehold((q) => recurringTx(q).decisions(householdId));
  const found = (await offered(ctx, decided)).items.find((p) => p.key === key);
  if (found) return found;
  const merchantId = key.split(":", 1)[0] ?? "";
  const known =
    decided.merchantIds.has(merchantId) || decided.rejections.some((r) => r.merchantId === merchantId);
  throw new ApiProblem(known ? "RECURRING_PROPOSAL_GONE" : "NOT_FOUND");
}

export const listRecurringProposalsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/recurring/proposals",
  operationId: "listRecurringProposals",
  summary:
    "Proposals of regular payments: series of one merchant's charges at a frequency with a fixed (± 10 %) or variable amount, from the last 430 days, still charging, and older ones whose account's transactions broke off before the next charge was due (BUD-07 FR 1–4)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description:
      "The current proposals by next date, then those found in history by latest charge; analysed anew on every read, without the merchants that are payments and the rejected series",
    schema: z.object({
      items: z.array(proposalSchema),
      /** The window had more transactions than one analysis reads; the oldest ones were left out. */
      more: z.boolean(),
      /** There are transactions but none has a counterparty, so there is nothing to search (FR 5). */
      noCounterparty: z.boolean(),
    }),
  },
  handler: async (_input, ctx) => {
    refuseScoped(ctx);
    const { items, more, noCounterparty } = await offered(ctx);
    return { items: items.map(presentProposal), more, noCounterparty };
  },
});

export const confirmRecurringProposalRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/proposals/confirm",
  operationId: "confirmRecurringProposal",
  summary:
    "Confirm a proposal as a regular payment, with any field edited (BUD-07 FR 4); its merchant gets no more proposals",
  access: { permission: "household.data.write", feature: FEATURE },
  create: true,
  bodyLimitBytes: BODY_LIMIT,
  problems: ["RECURRING_PROPOSAL_GONE"],
  request: {
    body: z
      .object({
        /** The proposal's `key` from `GET /v1/recurring/proposals`. */
        key: z.string().max(400),
        name: paymentFields.name.optional(),
        amount: moneyInput.optional(),
        frequency: paymentFields.frequency.optional(),
        anchorDate: isoDate.optional(),
        categoryId: paymentFields.categoryId,
        accountId: paymentFields.accountId,
        endDate: paymentFields.endDate,
        type: paymentFields.type.optional(),
        subscription: paymentFields.subscription,
        variable: paymentFields.variable,
      })
      .strict(),
  },
  response: { status: 201, description: "The new regular payment", schema: paymentSchema },
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const { payments, audit } = recurringServices(ctx);
    const proposal = await proposalOf(ctx, body.key);
    const edits = Object.entries(body).filter(([k, v]) => k !== "key" && v !== undefined);
    // The latest charge's account is only a default: a closed one (or a loan) is not offered, the payment gets none.
    let defaultAccount: string | null = proposal.accountId;
    if (body.accountId === undefined) {
      const latest = await payments.references.account(ctx.principal.householdId, proposal.accountId);
      if (!latest || latest.closed || latest.kind === "loan") defaultAccount = null;
    }
    const fields = await fieldsOf(ctx, {
      // The merchant's shown name, cut to the payment's 60 characters.
      name: [...proposal.merchant.name].slice(0, NAME_MAX).join(""),
      amount: proposal.expectedAmount.toJSON(),
      frequency: proposal.frequency,
      anchorDate: proposal.anchorDate,
      accountId: defaultAccount,
      type: proposal.type,
      variable: proposal.variable,
      ...Object.fromEntries(edits),
    });
    const { result, handOffs } = await ctx.inHousehold((q) =>
      confirmProposal(payments, recurringTx(q), caller(ctx), proposal, fields),
    );
    if (result === GONE) throw new ApiProblem("RECURRING_PROPOSAL_GONE");
    await handOffNow(audit, ctx.principal.householdId, handOffs);
    return presentPayment(result, await payments.today(ctx.principal.householdId));
  },
});

export const rejectRecurringProposalRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/proposals/reject",
  operationId: "rejectRecurringProposal",
  summary: "«Не регулярний»: the series is not proposed again (BUD-07 FR 4)",
  access: { permission: "household.data.write", feature: FEATURE },
  create: true,
  bodyLimitBytes: BODY_LIMIT,
  problems: ["RECURRING_PROPOSAL_GONE"],
  request: { body: z.object({ key: z.string().max(400) }).strict() },
  response: { status: 201, description: "The rejected series", schema: rejectionSchema },
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const { payments, audit } = recurringServices(ctx);
    const proposal = await proposalOf(ctx, body.key);
    const { result, handOffs } = await ctx.inHousehold((q) =>
      rejectProposal(payments, recurringTx(q), caller(ctx), proposal),
    );
    if (result === GONE) throw new ApiProblem("RECURRING_PROPOSAL_GONE");
    await handOffNow(audit, ctx.principal.householdId, handOffs);
    return {
      id: result.id,
      merchantId: result.merchantId,
      type: result.type,
      frequency: result.frequency,
      variable: result.variable,
      expectedAmount: result.expected.toJSON(),
      transactionIds: [...result.transactionIds],
      createdOn: result.createdOn,
    };
  },
});

export const createRecurringPaymentRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/payments",
  operationId: "createRecurringPayment",
  summary: "«Додати вручну»: a regular payment of the space (BUD-07 FR 6)",
  access: { permission: "household.data.write", feature: FEATURE },
  create: true,
  bodyLimitBytes: BODY_LIMIT,
  request: { body: z.object(paymentFields).strict() },
  response: { status: 201, description: "The new regular payment", schema: paymentSchema },
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const { payments, audit } = recurringServices(ctx);
    const fields = await fieldsOf(ctx, body);
    const { result, handOffs } = await ctx.inHousehold((q) =>
      createPayment(payments, recurringTx(q), caller(ctx), fields),
    );
    await handOffNow(audit, ctx.principal.householdId, handOffs);
    return presentPayment(result, await payments.today(ctx.principal.householdId));
  },
});

export const updateRecurringPaymentRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/recurring/payments/{paymentId}",
  operationId: "updateRecurringPayment",
  summary:
    "«Змінити платіж»: the fields sent change for the charges to come; those already paid stay as they were (BUD-07 FR 23)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: BODY_LIMIT,
  problems: ["VERSION_CONFLICT"],
  request: {
    params: z.object({ paymentId: z.uuid() }),
    body: z
      .object(paymentFields)
      .partial()
      .extend({
        /** The payment's `version` as the form was filled; changed meanwhile — 409 VERSION_CONFLICT. */
        version: z.number().int(),
      })
      .strict(),
  },
  response: { status: 200, description: "The payment after the change", schema: paymentSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { payments, tracking, audit } = recurringServices(ctx);
    const householdId = ctx.principal.householdId;
    const stored = await ctx.inHousehold((q) => recurringTx(q).payment(householdId, params.paymentId));
    if (!stored) throw new ApiProblem("NOT_FOUND");
    if (stored.version !== body.version)
      throw new ApiProblem("VERSION_CONFLICT", { extensions: { currentVersion: stored.version } });
    const { version, ...sent } = body;
    const fields = await editedFieldsOf(ctx, stored, sent);
    const update = await ctx.inHousehold((q) =>
      updatePayment(tracking, recurringTx(q), caller(ctx), stored.id, {
        version,
        fields,
        amountSent: sent.amount !== undefined,
      }),
    );
    if (update.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (update.kind === "conflict")
      throw new ApiProblem("VERSION_CONFLICT", { extensions: { currentVersion: update.version } });
    await handOffNow(audit, householdId, update.handOffs);
    const holds = await ctx.inHousehold((q) => recurringTx(q).holds(householdId));
    return presentPayment(update.result, await payments.today(householdId), holdsOf(holds, stored.id));
  },
});

export const listRecurringPaymentsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/recurring/payments",
  operationId: "listRecurringPayments",
  summary: "The space's regular payments, by name (BUD-07 FR 4, FR 6)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "The payments by name",
    schema: z.object({ items: z.array(paymentSchema) }),
  },
  handler: async (_input, ctx) => {
    refuseScoped(ctx);
    const { payments } = recurringServices(ctx);
    const householdId = ctx.principal.householdId;
    const { found, holds } = await ctx.inHousehold(async (q) => ({
      found: await recurringTx(q).payments(householdId),
      holds: await recurringTx(q).holds(householdId),
    }));
    const today = await payments.today(ctx.principal.householdId);
    return { items: found.map((p) => presentPayment(p, today, holdsOf(holds, p.id))) };
  },
});

export const getRecurringPaymentRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/recurring/payments/{paymentId}",
  operationId: "getRecurringPayment",
  summary: "One regular payment; another space's is not found",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params: z.object({ paymentId: z.uuid() }) },
  response: { status: 200, description: "The payment", schema: paymentSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { payments } = recurringServices(ctx);
    const householdId = ctx.principal.householdId;
    const { found, holds } = await ctx.inHousehold(async (q) => ({
      found: await recurringTx(q).payment(householdId, params.paymentId),
      holds: await recurringTx(q).holds(householdId),
    }));
    if (!found) throw new ApiProblem("NOT_FOUND");
    return presentPayment(found, await payments.today(ctx.principal.householdId), holdsOf(holds, found.id));
  },
});

/** FR 9, FR 11: a change of the expected amount — «11,99 € ▲ 2,00 €», «Сума зросла з 9,99 € (30 жовт.)». */
const amountChangeSchema = z.object({
  from: moneySchema,
  to: moneySchema,
  /** The date of the charge that changed it. */
  on: z.string(),
  transactionId: z.uuid(),
});

const presentChange = (c: AmountChange | null): z.input<typeof amountChangeSchema> | null =>
  c === null ? null : { from: c.from.toJSON(), to: c.to.toJSON(), on: c.on, transactionId: c.transactionId };

/** FR 9: one charge of the schedule and its status. */
const chargeSchema = z.object({
  /** The charge's date in the schedule (`YYYY-MM-DD`): it names the charge in the actions. */
  dueOn: z.string(),
  /** The amount expected for this charge, positive. */
  expectedAmount: moneySchema,
  /**
   * `paid` «✓ Сплачено <дата>» («Отримано»); `paid-late` «✓ Сплачено із запізненням · <дата>»; `expected` «• Очікується»;
   * `overdue` «! Прострочено на N дн.» («Дохід не надійшов · N дн.»); `skipped` «! Пропущено».
   */
  status: z.enum(CHARGE_STATUSES),
  /** The transaction that paid it. */
  transactionId: z.uuid().nullable(),
  paidOn: z.string().nullable(),
  /** The transaction's amount as charged (positive, in its currency). */
  amount: moneySchema.nullable(),
  /** «Прострочено на N дн.»: days from `dueOn` to today. */
  overdueDays: z.number().int().nullable(),
  /** The day the user marked it (FR 20 «Зарахувати», FR 21 «Позначити пропущеним»). */
  markedOn: z.string().nullable(),
  /** FR 12: paid in another currency at the nearest earlier rate — «приблизно». */
  approximate: z.boolean(),
  /** This charge changed the expected amount. */
  amountChange: amountChangeSchema.nullable(),
});

const presentCharge = (c: TrackedCharge): z.input<typeof chargeSchema> => ({
  dueOn: c.dueOn,
  expectedAmount: c.expected.toJSON(),
  status: c.status,
  transactionId: c.transactionId,
  paidOn: c.paidOn,
  amount: c.amount?.toJSON() ?? null,
  overdueDays: c.overdueDays,
  markedOn: c.markedOn,
  approximate: c.approximate,
  amountChange: presentChange(c.amountChange),
});

/** FR 9, FR 10: a payment's status — its state, the expected amount now, the latest and the next charge. */
const statusSchema = z.object({
  paymentId: z.uuid(),
  /** `possibly-cancelled` — «Можливо, скасований» (FR 10): no more in «Можна витратити» until «Залишити». */
  state: z.enum(PAYMENT_STATES),
  /**
   * FR 13: `paused` — today is within a pause; `cancelled` — «Позначено скасованим»; both until «Відновити», and
   * meanwhile not in «Можна витратити». Null — neither. More values may come.
   */
  hold: z.enum(HOLD_STATES).meta({ "x-extensible-enum": true }).nullable(),
  /** FR 11: the expected amount now. */
  expectedAmount: moneySchema,
  /** FR 9: the change the latest paid charge made to the expected amount («▲» / «▼»); null — none. */
  amountChange: amountChangeSchema.nullable(),
  /** FR 10: charges without a payment in a row, since the payment was added or «Залишити». */
  missesInRow: z.number().int(),
  /** FR 12: some charge was converted at the nearest earlier rate — «приблизно». */
  approximate: z.boolean(),
  /** «Останнє списання»: the latest charge due on or before today; null — none yet. */
  lastCharge: chargeSchema.nullable(),
  /** The next charge after today; null — none (the end date has passed). */
  nextCharge: chargeSchema.nullable(),
});

function presentStatus(paymentId: string, t: Tracking, today: string): z.input<typeof statusSchema> {
  const last = [...t.charges].reverse().find((c) => c.dueOn <= today);
  const next = t.charges.find((c) => c.dueOn > today);
  return {
    paymentId,
    state: t.state,
    hold: t.hold,
    expectedAmount: t.expected.toJSON(),
    amountChange: presentChange(t.amountChange),
    missesInRow: t.missesInRow,
    approximate: t.approximate,
    lastCharge: last ? presentCharge(last) : null,
    nextCharge: next ? presentCharge(next) : null,
  };
}

/**
 * The space's payments tracked as they are now (FR 8–12, FR 17); FR 11: an expected amount the charges changed is
 * written with its audit entry from the system (П-10 «автоматичне оновлення … без автора»).
 */
async function tracked(
  ctx: ProtectedContext,
): Promise<{ payments: StoredPayment[]; tracking: SpaceTracking }> {
  const { tracking: deps, audit } = recurringServices(ctx);
  const householdId = ctx.principal.householdId;
  const { payments, marks, holds } = await ctx.inHousehold(async (q) => ({
    payments: await recurringTx(q).payments(householdId),
    marks: await recurringTx(q).marks(householdId),
    holds: await recurringTx(q).holds(householdId),
  }));
  const tracking = await trackSpace(deps, householdId, payments, marks, holds);
  const handOffs = await ctx.inHousehold((q) =>
    recordAmounts(deps, recurringTx(q), householdId, payments, tracking),
  );
  await handOffNow(audit, householdId, handOffs);
  return { payments, tracking };
}

function outcome<R>(o: ChargeOutcome<R>): { result: R; handOffs: readonly RecurringHandOff[] } {
  if (o.kind === "not-found") throw new ApiProblem("NOT_FOUND");
  if (o.kind === "state") throw new ApiProblem("RECURRING_CHARGE_STATE");
  if (o.kind === "taken") throw new ApiProblem("RECURRING_TRANSACTION_TAKEN");
  return { result: o.result, handOffs: o.handOffs };
}

const paymentParams = z.object({ paymentId: z.uuid() });
const chargeParams = z.object({ paymentId: z.uuid(), dueOn: isoDate });

export const listRecurringStatusesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/recurring/statuses",
  operationId: "listRecurringStatuses",
  summary:
    "The status of each regular payment: «Можливо, скасований», the expected amount now and its change, the latest and the next charge (BUD-07 FR 8–12)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description:
      "One status per payment, in the payments' order; the charges matched anew on every read to the last 430 days of transactions",
    schema: z.object({ items: z.array(statusSchema) }),
  },
  handler: async (_input, ctx) => {
    refuseScoped(ctx);
    const { payments: deps } = recurringServices(ctx);
    const { payments, tracking } = await tracked(ctx);
    const today = await deps.today(ctx.principal.householdId);
    return {
      items: payments.map((p) => presentStatus(p.id, tracking.byPayment.get(p.id)!, today)),
    };
  },
});

export const listRecurringChargesRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/recurring/payments/{paymentId}/charges",
  operationId: "listRecurringCharges",
  summary:
    "A regular payment's charges with their statuses, newest first, through the next one (BUD-07 FR 8–12, FR 20, FR 21)",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params: paymentParams },
  response: {
    status: 200,
    description: "The payment's status and its charges within the last 430 days, newest first",
    schema: statusSchema.extend({ items: z.array(chargeSchema) }),
  },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { payments: deps } = recurringServices(ctx);
    const { tracking } = await tracked(ctx);
    const t = tracking.byPayment.get(params.paymentId);
    if (!t) throw new ApiProblem("NOT_FOUND");
    return {
      ...presentStatus(params.paymentId, t, await deps.today(ctx.principal.householdId)),
      items: [...t.charges].reverse().map(presentCharge),
    };
  },
});

export const skipRecurringChargeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/payments/{paymentId}/charges/{dueOn}/skip",
  operationId: "skipRecurringCharge",
  summary:
    "«Позначити пропущеним»: an overdue charge becomes «Пропущено» and is no longer matched by itself (BUD-07 FR 21, AC16)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["RECURRING_CHARGE_STATE"],
  request: { params: chargeParams },
  response: { status: 200, description: "The charge, «Пропущено»", schema: chargeSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { tracking: deps, audit } = recurringServices(ctx);
    const { result, handOffs } = outcome(
      await ctx.inHousehold((q) =>
        skipCharge(deps, recurringTx(q), caller(ctx), params.paymentId, params.dueOn),
      ),
    );
    await handOffNow(audit, ctx.principal.householdId, handOffs);
    return presentCharge(result);
  },
});

export const settleRecurringChargeRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/payments/{paymentId}/charges/{dueOn}/settle",
  operationId: "settleRecurringCharge",
  summary:
    "«Зарахувати за <місяць>»: a transaction no charge took pays an overdue or skipped charge — «Сплачено із запізненням» (BUD-07 FR 20, AC14)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  problems: ["RECURRING_CHARGE_STATE", "RECURRING_TRANSACTION_TAKEN"],
  request: {
    params: chargeParams,
    body: z
      .object({
        /** A transaction of the payment's type within the last 430 days that pays no charge. */
        transactionId: z.uuid(),
      })
      .strict(),
  },
  response: { status: 200, description: "The charge, «Сплачено із запізненням»", schema: chargeSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { tracking: deps, audit } = recurringServices(ctx);
    const { result, handOffs } = outcome(
      await ctx.inHousehold((q) =>
        settleCharge(deps, recurringTx(q), caller(ctx), params.paymentId, params.dueOn, body.transactionId),
      ),
    );
    await handOffNow(audit, ctx.principal.householdId, handOffs);
    return presentCharge(result);
  },
});

export const keepRecurringPaymentRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/payments/{paymentId}/keep",
  operationId: "keepRecurringPayment",
  summary:
    "«Залишити»: a payment «Можливо, скасований» stays; its misses are counted anew from today (BUD-07 FR 10, AC4)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["RECURRING_CHARGE_STATE"],
  request: { params: paymentParams },
  response: { status: 200, description: "The payment", schema: paymentSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { tracking: deps, payments, audit } = recurringServices(ctx);
    const { result, handOffs } = outcome(
      await ctx.inHousehold((q) => keepPayment(deps, recurringTx(q), caller(ctx), params.paymentId)),
    );
    await handOffNow(audit, ctx.principal.householdId, handOffs);
    return presentPayment(result, await payments.today(ctx.principal.householdId));
  },
});

/** FR 13: one hold action on a payment, under its lock; the payment with its holds. */
async function holdRoute(ctx: ProtectedContext, paymentId: string, request: HoldRequest) {
  refuseScoped(ctx);
  const { tracking: deps, payments, audit } = recurringServices(ctx);
  const today = await payments.today(ctx.principal.householdId);
  if (request.kind === "pause" && request.until !== null && request.until <= today)
    invalid([{ field: "until", issue: "not_after_today" }]);
  if (request.kind === "pause" && request.until !== null && request.until > addDays(today, MAX_PAUSE_DAYS))
    invalid([{ field: "until", issue: "too_far" }]);
  const householdId = ctx.principal.householdId;
  const { result, handOffs, holds } = await ctx.inHousehold(async (q) => {
    const done = outcome(await holdPayment(deps, recurringTx(q), caller(ctx), paymentId, request));
    return { ...done, holds: await recurringTx(q).holds(householdId) };
  });
  await handOffNow(audit, householdId, handOffs);
  return presentPayment(result, today, holdsOf(holds, paymentId));
}

export const pauseRecurringPaymentRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/payments/{paymentId}/pause",
  operationId: "pauseRecurringPayment",
  summary:
    "«Призупинити»: to a date or until «Відновити» — the payment's charges and its share of «Можна витратити» are gone meanwhile (BUD-07 FR 13)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  problems: ["RECURRING_CHARGE_STATE"],
  request: {
    params: paymentParams,
    body: z
      .object({
        /**
         * The last day paused: after today (else 400 `not_after_today`) and at most 3660 days after it (else 400
         * `too_far`); null or left out — until «Відновити».
         */
        until: isoDate.nullable().optional(),
      })
      .strict(),
  },
  response: { status: 200, description: "The payment, paused", schema: paymentSchema },
  handler: async ({ params, body }, ctx) => {
    if (body.until != null && !isCalendarDate(body.until)) invalid([{ field: "until", issue: "invalid" }]);
    return holdRoute(ctx, params.paymentId, { kind: "pause", until: body.until ?? null });
  },
});

export const cancelRecurringPaymentRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/payments/{paymentId}/cancel",
  operationId: "cancelRecurringPayment",
  summary:
    "«Позначити скасованим»: a mark in the app only (nothing is cancelled at the provider) — the payment leaves the plan from this month, its history stays (BUD-07 FR 13)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["RECURRING_CHARGE_STATE"],
  request: { params: paymentParams },
  response: { status: 200, description: "The payment, marked cancelled", schema: paymentSchema },
  handler: async ({ params }, ctx) => holdRoute(ctx, params.paymentId, { kind: "cancel" }),
});

export const resumeRecurringPaymentRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/recurring/payments/{paymentId}/resume",
  operationId: "resumeRecurringPayment",
  summary:
    "«Відновити»: a paused or cancelled payment is active again from today; its misses are counted anew (BUD-07 FR 13)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["RECURRING_CHARGE_STATE"],
  request: { params: paymentParams },
  response: { status: 200, description: "The payment, active", schema: paymentSchema },
  handler: async ({ params }, ctx) => holdRoute(ctx, params.paymentId, { kind: "resume" }),
});

export const recurringRoutes = [
  listRecurringProposalsRoute,
  confirmRecurringProposalRoute,
  rejectRecurringProposalRoute,
  createRecurringPaymentRoute,
  updateRecurringPaymentRoute,
  listRecurringPaymentsRoute,
  getRecurringPaymentRoute,
  listRecurringStatusesRoute,
  listRecurringChargesRoute,
  listRecurringCalendarRoute,
  listRecurringMonthRoute,
  skipRecurringChargeRoute,
  settleRecurringChargeRoute,
  keepRecurringPaymentRoute,
  pauseRecurringPaymentRoute,
  cancelRecurringPaymentRoute,
  resumeRecurringPaymentRoute,
];
