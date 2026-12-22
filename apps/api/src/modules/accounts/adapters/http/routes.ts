import { Money } from "@willowsum/domain-kernel";
import { z } from "zod";
import { ApiProblem } from "../../../../platform/http/problem.ts";
import { decodeCursor, encodeCursor, pageOf, pageQuery } from "../../../../platform/http/pagination.ts";
import { defineRoute, type ProtectedContext } from "../../../../platform/http/route.ts";
import { logEvent } from "../../../../platform/telemetry/signals.ts";
import {
  addCurrency,
  joinAccount,
  splitWallet,
  undoWalletMove,
  type WalletMoveRefusal,
  removeCurrency,
  accountsPage,
  accountsSummary,
  creditCards,
  saveCardStatement,
  type CardStatementView,
  type CreditCardView,
  accountView,
  applyHandOff,
  balanceHistory,
  balanceNow,
  closeAccount,
  closingPreview,
  mergeAccounts,
  settlePending,
  createAccount,
  createdAccountView,
  deleteAdjustment,
  findDuplicate,
  reopenAccount,
  reorderAccounts,
  updateAccountDetails,
  updateAccountDisplay,
  updateAccountSettings,
  updateBalance,
  setOpeningBalance,
  type AccountListItem,
  type AdjustmentView,
  type ManageRefusal,
  type Settled,
  type AccountView,
  type ConvertedAmount,
  type ReportedSum,
  type HandOff,
  type CurrencyRefusal,
} from "../../application/index.ts";
import {
  ACCOUNT_KINDS,
  ACCOUNT_NAME_MAX,
  BALANCE_RANGES,
  DEFAULT_BALANCE_RANGE,
  ACCOUNT_SOURCES,
  ACCOUNT_STATES,
  ACCOUNT_STATUSES,
  OPENING_CHOICES,
  undoableUntil,
  ORDER_ACCOUNTS_MAX,
  CURRENCIES_MAX,
  bankInstitution,
  INSTITUTION_NAME_MAX,
  institutionKey,
  institutionOf,
  NOTE_MAX,
  parseAccountNumber,
  searchBanks,
  type FieldIssue,
} from "../../domain/index.ts";
import { STATEMENT_STATES } from "../../../liabilities/index.ts";
import { bankRegistry } from "../banks/registry.ts";
import { accountsListTx, accountsTx } from "../db/store.ts";
import { accountKinds } from "../queue/hand-off.ts";
import { type AccountsServices, accountsServicesOnce } from "./services.ts";

/**
 * Money accounts (FIN-01@PoC FR 1–8, FR 12, FR 16, FR 25; «Новий рахунок», S-052): create an account with its opening
 * balance, read one account, and the duplicate check of the form. The space is the session's (П-5): an account of
 * another space is «not found». Behind the release flag `accounts.manual` (ships off) under the feature key of the
 * same name; manual accounts have no plan limit (FIN-01 «Ліміти плану»).
 */
const MODULE = "accounts";
const FEATURE = "accounts.manual";

/** The bounds of 4 UTF-16 units per character only cap the body; the rules count code points (domain). */
const typedAmount = z
  .string()
  .max(48)
  .meta({ description: "A plain decimal, e.g. 1200.50; at most the currency's minor units" });
const currency = z.string().max(10).meta({ description: "ISO 4217 code" });
const isoDate = z.string().max(10).meta({ description: "YYYY-MM-DD" });
const optional = <T extends z.ZodType>(schema: T) => schema.nullable().optional();
const institutionInput = z
  .object({
    name: z.string().max(INSTITUTION_NAME_MAX * 4),
    country: z.string().max(2).meta({ description: "ISO 3166-1 alpha-2" }),
  })
  .strict();

const moneySchema = z.object({ amount: z.string(), currency: z.string() });
const ownerSchema = z.object({
  ownerAccountId: z.uuid(),
  share: z.string().meta({ description: "Percent, a decimal string" }),
  validFrom: z.string(),
  validTo: z.string().nullable(),
});

/** «Коригування залишку» (FIN-12 FR 14, FR 15; FIN-04 FR 11): the one adjustment of a currency of the account. */
const adjustmentSchema = z.object({
  /** The adjustment's id (the ledger entry in effect): it changes when the adjustment changes. */
  id: z.uuid(),
  /** What it adds to the balance, from the holder's side. */
  amount: moneySchema,
  date: z.string(),
  /** A manual account's adjustment is permanent; an imported one's is recounted by the next statement. */
  permanent: z.boolean(),
});

const accountSchema = z.object({
  id: z.uuid(),
  kind: z.enum(ACCOUNT_KINDS).meta({ "x-extensible-enum": true }),
  /** «Готівкові» or «Кредитні» (FIN-01 FR 14, FR 19). */
  group: z.enum(["cash", "credit"]),
  name: z.string(),
  institution: z.object({ name: z.string(), country: z.string() }).nullable(),
  /** Only the last 4 characters of the IBAN or number, never the full value (FIN-01 AC7). */
  number: z.object({ last4: z.string(), masked: z.string() }).nullable(),
  note: z.string().nullable(),
  status: z.enum(ACCOUNT_STATUSES).meta({ "x-extensible-enum": true }),
  /** The date of «Закритий» (FIN-12 FR 7, FR 8); null while active. */
  closedOn: z.string().nullable(),
  source: z.enum(ACCOUNT_SOURCES).meta({ "x-extensible-enum": true }),
  /** «Обране» (FIN-01 FR 20): the page shows it at the top of its group. */
  favourite: z.boolean(),
  /** «Приховати» (FIN-12@accounts FR 10): the page shows it only under «Приховані · N» of its group. */
  hidden: z.boolean(),
  /** «Враховувати в net worth» (FIN-12@accounts FR 10): on for a new account; off takes it out of net worth. */
  includeInNetWorth: z.boolean(),
  /** «Активний», «Прихований» or «Закритий» (FIN-12@accounts FR 11): only the user's actions set it, never the age of a transaction. */
  state: z.enum(ACCOUNT_STATES).meta({ "x-extensible-enum": true }),
  openedOn: z.string(),
  owners: z.array(ownerSchema),
  /** Per currency: today's balance from the ledger in the subaccount's currency; a debt is negative. */
  currencies: z.array(
    z.object({
      currency: z.string(),
      balance: moneySchema,
      balanceDate: z.string(),
      /** FIN-01@main-flows FR 2: false — an account created from a file has no balance yet, the card offers «Вказати залишок». */
      balanceSet: z.boolean(),
      /** IMP-17 FR 4: «Залишок відрізняється від виписки на N»; `balance` is the statement's closing balance. */
      statement: z
        .object({ balance: moneySchema, on: z.string(), difference: moneySchema })
        .nullable()
        .optional(),
    }),
  ),
  /** The adjustments of «Оновити залишок» in effect, at most one per currency (FIN-12 FR 14, FR 15). */
  adjustments: z.array(adjustmentSchema.extend({ currency: z.string() })),
  savings: z.object({ annualRate: z.string().nullable() }).nullable(),
  deposit: z
    .object({
      annualRate: z.string().nullable(),
      openedOn: z.string().nullable(),
      maturesOn: z.string().nullable(),
      /** «Нараховано (розрахунково)» (FIN-01 FR 9–11); null without a rate, an opening or a maturity date. */
      accrual: z
        .object({
          accrued: moneySchema,
          days: z.number().int(),
          daysToMaturity: z.number().int(),
          matured: z.boolean(),
        })
        .nullable(),
    })
    .nullable(),
  creditCard: z
    .object({
      annualRate: z.string().nullable(),
      creditLimit: moneySchema.nullable(),
      gracePeriodDays: z.number().int().nullable(),
      debt: moneySchema,
      /** The credit limit minus the debt (FIN-01 FR 16); null without a limit. */
      available: moneySchema.nullable(),
      /** «Строк дії» (FIN-12 FR 4): YYYY-MM, or null. */
      cardExpiry: z.string().nullable(),
    })
    .nullable(),
  loan: z
    .object({
      annualRate: z.string().nullable(),
      monthlyPayment: moneySchema.nullable(),
      /** «Ставка змінна» (BUD-19 FR 9; FIN-01 FR 3): the bank's rate changes. */
      rateVariable: z.boolean(),
      debt: moneySchema,
      /** «Додайте ставку і платіж» (FIN-12 FR 5, AC12): the rate or the monthly payment is not entered yet. */
      termsMissing: z.boolean(),
    })
    .nullable(),
});

const money = (m: Money) => m.toJSON();
const adjustmentOut = (a: AdjustmentView | null) =>
  a && { id: a.entryId, amount: money(a.amount), date: a.date, permanent: a.permanent };
const maybeMoney = (m: Money | null) => (m === null ? null : m.toJSON());

function present(v: AccountView): z.input<typeof accountSchema> {
  return {
    ...v,
    owners: [...v.owners],
    currencies: v.currencies.map((c) => ({
      ...c,
      balance: money(c.balance),
      statement: c.statement && {
        balance: money(c.statement.balance),
        on: c.statement.on,
        difference: money(c.statement.difference),
      },
    })),
    adjustments: v.adjustments.map((a) => ({ ...adjustmentOut(a)!, currency: a.currency })),
    deposit: v.deposit && {
      ...v.deposit,
      accrual: v.deposit.accrual && { ...v.deposit.accrual, accrued: money(v.deposit.accrual.accrued) },
    },
    creditCard: v.creditCard && {
      ...v.creditCard,
      creditLimit: maybeMoney(v.creditCard.creditLimit),
      debt: money(v.creditCard.debt),
      available: maybeMoney(v.creditCard.available),
    },
    loan: v.loan && {
      ...v.loan,
      monthlyPayment: maybeMoney(v.loan.monthlyPayment),
      debt: money(v.loan.debt),
    },
  };
}

/**
 * ARC-04 FR 2: the hand-off of a committed change, right away — outside any accounts transaction (each step in its
 * module's own one). A failure is no failure of the request: the change is made and its job is in the accounts queue,
 * so the worker finishes the hand-off. Logged as `accounts.hand_off_deferred` (WARN, the error class only).
 */
async function handOffNow(
  ctx: ProtectedContext,
  deps: AccountsServices["deps"],
  handOff: HandOff,
): Promise<boolean> {
  try {
    await applyHandOff(
      deps,
      accountKinds((work) => ctx.inHousehold(work)),
      ctx.principal.householdId,
      handOff,
    );
    return true;
  } catch (error) {
    logEvent("accounts.hand_off_deferred", "warn", {
      "ws.module": MODULE,
      "error.type": error instanceof Error ? error.constructor.name || error.name : typeof error,
    });
    return false;
  }
}

/** Where the form is wrong: the field and an issue code, never the value sent. */
function invalid(issues: readonly FieldIssue[]): ApiProblem {
  return new ApiProblem("VALIDATION_FAILED", {
    errors: issues.map((i) => ({ in: "body" as const, path: i.field, issue: i.issue })),
  });
}

export const createAccountRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts",
  operationId: "createAccount",
  summary: "Create a money account with its opening balance («Новий рахунок»)",
  // Lead decision (2026-12-17; власник не схвалював; #1853): one «право створювати рахунки» for the manual form and the import.
  access: { permission: "accounts.create", feature: FEATURE },
  create: true,
  // The full number is sealed (FIN-01 AC7): the stored request hash covers only its last 4 characters, which are
  // clear anyway, so the hash cannot be searched for the full IBAN.
  idempotencyHashInput: ({ body }) => {
    if (typeof body.number !== "string") return body;
    const parsed = parseAccountNumber(body.number);
    return { ...body, number: typeof parsed === "string" ? null : parsed.last4 };
  },
  bodyLimitBytes: 32 * 1024,
  problems: ["ACCOUNT_DUPLICATE"],
  request: {
    body: z
      .object({
        /** «Тип рахунку*» (FIN-01 FR 1); the form preselects «Поточний». */
        kind: z.enum(ACCOUNT_KINDS),
        /** «Назва*»: one line, 1–80 characters. */
        name: z.string().max(ACCOUNT_NAME_MAX * 4),
        /** «Банк або установа»: name and country (FR 4). */
        institution: optional(institutionInput),
        /** «Залишок*» + «Валюта*»; for a credit card and a loan «Залишок боргу*» (the debt, not negative). */
        balance: z.object({ amount: typedAmount, currency }).strict(),
        /** «На дату*» */
        balanceDate: isoDate,
        /** «+ додати ще валюту» (FR 12): a current account's further currencies, each with its balance and date. */
        extraCurrencies: optional(
          z.array(z.object({ amount: typedAmount, currency, date: isoDate }).strict()).max(CURRENCIES_MAX),
        ),
        /** «Номер · останні 4 цифри / IBAN»: the last 4 characters, or a full IBAN or account number (sealed). */
        number: optional(z.string().max(64)),
        /** «Нотатка»: up to 1 000 characters. */
        note: optional(z.string().max(NOTE_MAX * 4)),
        /** «Ощадний», «Депозит», «Кредитна картка», «Кредит» (required): percent per year, 0–100, two decimals. */
        annualRate: optional(z.string().max(10)),
        /** «Депозит» (FR 8). */
        depositOpenedOn: optional(isoDate),
        depositMaturesOn: optional(isoDate),
        /** «Кредитна картка»: «Кредитний ліміт» and «Пільговий період» (days). */
        creditLimit: optional(typedAmount),
        gracePeriodDays: optional(z.number().int().min(0).max(365)),
        /** «Кредит»: «Щомісячний платіж*», more than 0, in the account's currency. */
        monthlyPayment: optional(typedAmount),
        /** «Кредит»: «Ставка змінна» (BUD-19 FR 9; FIN-01 FR 3), off by default. */
        rateVariable: optional(z.boolean()),
        /** FIN-01@main-flows FR 2: created for the transactions of a file (source `import`): the balance is given later. */
        fromFile: optional(z.boolean()),
      })
      .strict(),
  },
  response: { status: 201, description: "The new account with its balances", schema: accountSchema },
  handler: async ({ body }, ctx) => {
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) => createAccount(deps, accountsTx(q), caller, body));
    if (result.kind === "invalid") throw invalid(result.issues);
    if (result.kind === "duplicate") throw new ApiProblem("ACCOUNT_DUPLICATE");
    // The account exists from here: the answer must not fail, or a retry with the same Idempotency-Key would create
    // a second one (the key is released when the handler throws).
    if (await handOffNow(ctx, deps, result.handOff)) {
      const view = await ctx
        .inHousehold((q) => accountView(deps, accountsTx(q), caller.householdId, result.accountId))
        .catch(() => null);
      if (view) return present(view);
    }
    return present(await createdAccountView(deps, caller.householdId, result.created));
  },
});

export const getAccountRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/accounts/{accountId}",
  operationId: "getAccount",
  summary: "One money account with today's balances; another space's account is not found",
  access: { permission: "household.data.read", feature: FEATURE },
  request: { params: z.object({ accountId: z.uuid() }) },
  response: { status: 200, description: "The account", schema: accountSchema },
  handler: async ({ params }, ctx) => {
    // A scoped member: «Рахунки» are closed by the visibility policy's default (00-general «Область доступу»), and
    // the policy is not modelled yet — not found, exactly like an unknown id.
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { deps } = await accountsServicesOnce(ctx);
    const view = await ctx.inHousehold((q) =>
      accountView(deps, accountsTx(q), ctx.principal.householdId, params.accountId),
    );
    if (!view) throw new ApiProblem("NOT_FOUND");
    return present(view);
  },
});

/**
 * GRID-02@PoC FR 16 (server part): the balance chart of «Картка рахунку» for the period switch «1М · 3М · 1Р · Усе»
 * (default «3М»). Per currency of the account, the balance at the end of each date as the card shows it — from the same
 * journal reads, so the last point (today) is the card's balance — and the change over the range. Bounded: daily for
 * «1М»/«3М», weekly for «1Р», monthly for «Усе» (the step widens to stay within the cap). Read like the card: a scoped
 * member, another space's or an unknown account — the same 404.
 */
export const accountBalanceHistoryRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/accounts/{accountId}/balance-history",
  operationId: "getAccountBalanceHistory",
  summary:
    "The account card's balance chart for «1М · 3М · 1Р · Усе»: per currency, the balance at each date, the last one today",
  access: { permission: "household.data.read", feature: FEATURE },
  request: {
    params: z.object({ accountId: z.uuid() }),
    query: z.object({
      range: z.enum(BALANCE_RANGES).default(DEFAULT_BALANCE_RANGE).meta({
        description: "«1М» 1m, «3М» 3m (default), «1Р» 1y, «Усе» all — since the account's opening",
      }),
    }),
  },
  response: {
    status: 200,
    description: "The chart's points, oldest first, per currency of the account",
    schema: z.object({
      range: z.enum(BALANCE_RANGES),
      step: z.object({ unit: z.enum(["day", "week", "month"]), size: z.number().int() }),
      from: isoDate,
      to: isoDate,
      currencies: z.array(
        z.object({
          currency,
          /** The last point minus the first: the change shown beside the switch («за 3 місяці»). */
          change: moneySchema,
          points: z.array(z.object({ date: isoDate, balance: moneySchema })),
        }),
      ),
    }),
  },
  handler: async ({ params, query }, ctx) => {
    // As the card (getAccount): «Рахунки» are closed to a scoped member by the visibility policy's default.
    if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
    const { deps } = await accountsServicesOnce(ctx);
    const history = await ctx.inHousehold((q) =>
      balanceHistory(deps, accountsTx(q), ctx.principal.householdId, params.accountId, query.range),
    );
    if (!history) throw new ApiProblem("NOT_FOUND");
    return {
      range: history.range,
      step: history.step,
      from: history.from,
      to: history.to,
      currencies: history.currencies.map((c) => ({
        currency: c.currency,
        change: money(c.change),
        points: c.points.map((p) => ({ date: p.date, balance: money(p.balance) })),
      })),
    };
  },
});

export const findDuplicateAccountRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/duplicate-check",
  operationId: "findDuplicateAccount",
  summary:
    "The existing account a new one would duplicate (same institution, number or IBAN and currency), or null",
  // Creating needs it, and it tells whether an account exists: the same right as creating (a scoped member who
  // only reads within a scope must not probe for accounts outside it).
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  request: {
    body: z
      .object({
        institution: optional(institutionInput),
        number: z.string().max(64),
        currencies: z.array(currency).min(1).max(CURRENCIES_MAX),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "«Такий рахунок уже є: <установа> ••<4 символи>» with the account to open, or null",
    schema: z.object({
      duplicate: z
        .object({ accountId: z.uuid(), institution: z.string(), maskedNumber: z.string() })
        .nullable(),
    }),
  },
  handler: async ({ body }, ctx) => {
    const { deps } = await accountsServicesOnce(ctx);
    const number = parseAccountNumber(body.number);
    const issues: FieldIssue[] = [];
    if (typeof number === "string") issues.push({ field: "number", issue: number });
    const institution = body.institution ? institutionOf(body.institution) : null;
    if (body.institution && !institution) issues.push({ field: "institution", issue: "invalid" });
    if (issues.length > 0 || typeof number === "string") throw invalid(issues);
    const householdId = ctx.principal.householdId;
    const duplicate = await ctx.inHousehold((q) =>
      findDuplicate(deps, accountsTx(q), householdId, {
        institutionKey: institutionKey(institution),
        number,
        currencies: body.currencies,
      }),
    );
    return { duplicate };
  },
});

const bankSchema = z.object({
  /** The bank's code (МФО) in the NBU list. */
  code: z.string(),
  name: z.string(),
  /** Always «Україна» (UA) for a bank of the directory. */
  country: z.string(),
});

/**
 * «Банк або установа» (FIN-01@PoC FR 4, AC22): the search of the built-in directory of NBU banks for the account form
 * and «Реквізити». Picking a bank fills `institution` with its name and the country «Україна»; «Інша установа» sends a
 * name and a country by hand, and neither changes the directory. The directory is the versioned file of the app (no
 * call to the NBU at run time); `source` names it for the attribution. Same right as creating an account.
 */
export const searchBanksRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/accounts/banks",
  operationId: "searchBanks",
  summary: "Banks of the built-in NBU directory whose name contains the text (all of them for an empty text)",
  access: { permission: "household.data.write", feature: FEATURE },
  list: true,
  request: {
    query: z.object({
      ...pageQuery.shape,
      q: z
        .string()
        .max(INSTITUTION_NAME_MAX * 4)
        .optional(),
    }),
  },
  response: {
    status: 200,
    description:
      "A page of banks, names starting with the text first, then by name; the directory's source and date",
    schema: pageOf(bankSchema).extend({
      source: z.object({
        attribution: z.string(),
        url: z.string(),
        /** The date of the NBU list the directory was built from. */
        asOf: z.string(),
      }),
    }),
  },
  handler: async ({ query }) => {
    const registry = bankRegistry();
    const from = query.cursor ? decodeCursor(query.cursor, bankPosition).o : 0;
    const hits = searchBanks(registry, query.q ?? "");
    const page = hits.slice(from, from + query.limit);
    return {
      items: page.map((bank) => ({ code: bank.code, ...bankInstitution(bank) })),
      nextCursor: from + query.limit < hits.length ? encodeCursor({ o: from + query.limit }) : null,
      source: { attribution: registry.source.attribution, url: registry.source.url, asOf: registry.asOf },
    };
  },
});
const bankPosition = z.object({ o: z.number().int().min(0) });

/** A sum in the profile currency: unrounded; null only when no amount has any rate (never 0). */
const reportedSumSchema = z.object({
  total: moneySchema.nullable(),
  /** «приблизно»: a rate older than 3 calendar days (VAL-04), or an amount without any rate left out. */
  approximate: z.boolean(),
  /** Amounts left out for want of any rate («Курс недоступний»). */
  unavailableCount: z.number().int(),
});
const convertedSchema = z.object({
  currency: z.string(),
  /** In its own currency, as the ledger has it (a debt negative). */
  amount: moneySchema,
  /** In the profile currency; null without any rate. */
  equivalent: moneySchema.nullable(),
  /** The date of the NBU rate used; null when nothing was converted. */
  rateDate: z.string().nullable(),
  approximate: z.boolean(),
  restricted: z.boolean(),
});

const sum = (r: ReportedSum) => ({ ...r, total: maybeMoney(r.total) });
const convertedOut = (c: ConvertedAmount) => ({
  ...c,
  amount: money(c.amount),
  equivalent: maybeMoney(c.equivalent),
});

/** Scoped members: «Рахунки» are closed by the visibility policy's default (00-general «Область доступу»). */
function refuseScoped(ctx: { principal: { scoped: boolean } }): void {
  if (ctx.principal.scoped) throw new ApiProblem("NOT_FOUND");
}

export const accountsSummaryRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/accounts/summary",
  operationId: "getAccountsSummary",
  summary:
    "«Гроші разом» with the breakdown by currency, the «Кредитні» header and «Джерела даних» (active accounts)",
  access: { permission: "household.data.read", feature: FEATURE },
  response: {
    status: 200,
    description: "Totals in the profile currency at the dated NBU rate (fx-rates); amounts unrounded",
    schema: z.object({
      /** The profile currency. */
      currency: z.string(),
      /** FIN-01 FR 18: cash accounts minus the credit cards' debt; loans never count. */
      moneyTogether: reportedSumSchema.extend({
        staleRateCount: z.number().int(),
        /** «курс НБУ на <дата>»: the earliest rate date used; null when nothing was converted. */
        rate: z.object({ source: z.string(), date: z.string() }).nullable(),
        /** One bar segment and legend line per currency: the largest equivalent first. */
        breakdown: z.array(
          convertedSchema.extend({
            /** Whole percent of the bar (they add up to 100); null without a segment. */
            percent: z.number().int().nullable(),
          }),
        ),
      }),
      /** FIN-01 FR 14 (board S-050): the «Готівкові» group's total — «{cash} готівкові − {credit} кредитні». */
      cash: reportedSumSchema,
      /** FIN-01 FR 19: what is owed on cards, and «Кредити: −<сума>» (both positive debts). */
      credit: z.object({ cardDebt: reportedSumSchema, loanDebt: reportedSumSchema }),
      /** FIN-01 FR 21: active accounts per source. */
      sources: z.object({ import: z.number().int(), manual: z.number().int() }),
      /**
       * FIN-12@accounts FR 10, AC9: net worth of the accounts — every active account with «Враховувати в net worth» on,
       * hidden ones too; a card's and a loan's debt negative.
       */
      netWorth: reportedSumSchema,
      /** FIN-12@accounts FR 10: «Приховані · N» — active hidden accounts per group (out of «Гроші разом» and the headers). */
      hidden: z.object({ cash: z.number().int(), credit: z.number().int() }),
    }),
  },
  handler: async (_request, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const s = await ctx.inHousehold((q) =>
      accountsSummary(deps, accountsListTx(q), ctx.principal.householdId),
    );
    return {
      currency: s.currency,
      moneyTogether: {
        ...sum(s.moneyTogether),
        staleRateCount: s.moneyTogether.staleRateCount,
        rate: s.moneyTogether.rate,
        breakdown: s.moneyTogether.breakdown.map((b) => ({ ...convertedOut(b), percent: b.percent })),
      },
      cash: sum(s.cash),
      credit: { cardDebt: sum(s.credit.cardDebt), loanDebt: sum(s.credit.loanDebt) },
      sources: s.sources,
      netWorth: sum(s.netWorth),
      hidden: s.hidden,
    };
  },
});

const listItemSchema = z.object({
  id: z.uuid(),
  kind: z.enum(ACCOUNT_KINDS).meta({ "x-extensible-enum": true }),
  group: z.enum(["cash", "credit"]),
  name: z.string(),
  institution: z.object({ name: z.string(), country: z.string() }).nullable(),
  number: z.object({ last4: z.string(), masked: z.string() }).nullable(),
  status: z.enum(ACCOUNT_STATUSES).meta({ "x-extensible-enum": true }),
  closedOn: z.string().nullable(),
  source: z.enum(ACCOUNT_SOURCES).meta({ "x-extensible-enum": true }),
  /** «Дата останнього оновлення»: the latest balance date of the account. */
  updatedOn: z.string(),
  /** «Обране» (FIN-01 FR 20): the page shows it at the top of its group; the list keeps «Власний порядок». */
  favourite: z.boolean(),
  /** «Приховати» (FIN-12@accounts FR 10): the page shows it only under «Приховані · N» of its group. */
  hidden: z.boolean(),
  /** «Враховувати в net worth» (FIN-12@accounts FR 10): on for a new account; off takes it out of net worth. */
  includeInNetWorth: z.boolean(),
  /** «Активний», «Прихований» or «Закритий» (FIN-12@accounts FR 11): only the user's actions set it, never the age of a transaction. */
  state: z.enum(ACCOUNT_STATES).meta({ "x-extensible-enum": true }),
  /** The account in the profile currency (a debt negative); a multi-currency account is one row (FR 13). */
  inProfileCurrency: reportedSumSchema,
  /** Each subaccount in its own currency and in the profile currency. */
  currencies: z.array(convertedSchema),
  creditCard: z
    .object({
      creditLimit: moneySchema.nullable(),
      gracePeriodDays: z.number().int().nullable(),
      debt: moneySchema,
      available: moneySchema.nullable(),
    })
    .nullable(),
  loan: z
    .object({
      annualRate: z.string().nullable(),
      monthlyPayment: moneySchema.nullable(),
      rateVariable: z.boolean(),
      debt: moneySchema,
      termsMissing: z.boolean(),
    })
    .nullable(),
});

const listPosition = z.object({ i: z.uuid() }).strict();

function presentItem(item: AccountListItem): z.input<typeof listItemSchema> {
  return {
    ...item,
    inProfileCurrency: sum(item.inProfileCurrency),
    currencies: item.currencies.map(convertedOut),
    creditCard: item.creditCard && {
      creditLimit: maybeMoney(item.creditCard.creditLimit),
      gracePeriodDays: item.creditCard.gracePeriodDays,
      debt: money(item.creditCard.debt),
      available: maybeMoney(item.creditCard.available),
    },
    loan: item.loan && {
      annualRate: item.loan.annualRate,
      monthlyPayment: maybeMoney(item.loan.monthlyPayment),
      rateVariable: item.loan.rateVariable,
      debt: money(item.loan.debt),
      termsMissing: item.loan.termsMissing,
    },
  };
}

export const listAccountsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/accounts",
  operationId: "listAccounts",
  summary:
    "The space's money accounts with today's balances, in «Власний порядок»: the positions the user set, then the accounts never ordered in the order they were added (FIN-12@PoC v2 FR 3)",
  access: { permission: "household.data.read", feature: FEATURE },
  list: true,
  request: {
    query: z.object({
      ...pageQuery.shape,
      /** «Готівкові» or «Кредитні» (FIN-01 FR 14); both when absent. */
      group: z.enum(["cash", "credit"]).optional(),
      /** «Параметри» → «Показати закриті» (FIN-01 FR 22). */
      includeClosed: z.enum(["true", "false"]).optional(),
      /**
       * FIN-12@accounts FR 10: `include` (the default) lists hidden accounts with the rest, `exclude` leaves them out,
       * `only` gives the rows «Приховані · N» expands.
       */
      hidden: z.enum(["include", "exclude", "only"]).optional(),
    }),
  },
  response: { status: 200, description: "A page of accounts", schema: pageOf(listItemSchema) },
  handler: async ({ query }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const after = query.cursor ? decodeCursor(query.cursor, listPosition) : null;
    const page = await ctx.inHousehold((q) =>
      accountsPage(deps, accountsListTx(q), ctx.principal.householdId, {
        group: query.group ?? null,
        includeClosed: query.includeClosed === "true",
        hidden: query.hidden ?? "include",
        after: after && { id: after.i },
        limit: query.limit,
      }),
    );
    return {
      items: page.items.map(presentItem),
      nextCursor: page.next ? encodeCursor({ i: page.next.id }) : null,
    };
  },
});

const statementSchema = z.object({
  statementDate: z.string(),
  dueDate: z.string(),
  balance: moneySchema,
  minimumPayment: moneySchema,
  /**
   * «Сплачено з виписки»: everything put on the card after the statement date and up to the due date (and today),
   * refunds and cashback too; it lowers what is left of the statement.
   */
  paid: moneySchema,
  /**
   * Of `paid`, the payments: transfers from own accounts and one-sided transfers that pay the card. Only they cover the
   * minimum payment (FIN-14 FR 3).
   */
  payments: moneySchema,
  /** «Не сплачено», «Сплачено частково», «Сплачено» (FIN-14 FR 3). */
  state: z.enum(STATEMENT_STATES).meta({ "x-extensible-enum": true }),
  /** «Покрито»: `payments` is at least the minimum payment. */
  minimumCovered: z.boolean(),
});

const presentStatement = (s: CardStatementView): z.input<typeof statementSchema> => ({
  ...s,
  balance: money(s.balance),
  minimumPayment: money(s.minimumPayment),
  paid: money(s.paid),
  payments: money(s.payments),
});

const creditCardSchema = z.object({
  accountId: z.uuid(),
  name: z.string(),
  institution: z.object({ name: z.string(), country: z.string() }).nullable(),
  number: z.object({ last4: z.string(), masked: z.string() }).nullable(),
  source: z.enum(ACCOUNT_SOURCES).meta({ "x-extensible-enum": true }),
  status: z.enum(ACCOUNT_STATUSES),
  hidden: z.boolean(),
  /** In the card's currency: positive — owed; negative — overpaid. */
  debt: moneySchema,
  /** «Переплата» (FIN-14 FR 9); null without one. */
  overpayment: moneySchema.nullable(),
  creditLimit: moneySchema.nullable(),
  /** «Введено вручну» (FR 5); null without a limit. */
  limitSource: z.enum(["manual"]).meta({ "x-extensible-enum": true }).nullable(),
  available: moneySchema.nullable(),
  /** Whole percent in the card's currency (FR 10); 0 when overpaid; null without a limit. */
  utilisationPercent: z.number().int().nullable(),
  /** The latest statement typed; null without one. */
  statement: statementSchema.nullable(),
});

const presentCard = (c: CreditCardView): z.input<typeof creditCardSchema> => ({
  ...c,
  debt: money(c.debt),
  overpayment: maybeMoney(c.overpayment),
  creditLimit: maybeMoney(c.creditLimit),
  available: maybeMoney(c.available),
  statement: c.statement && presentStatement(c.statement),
});

export const creditCardsRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/accounts/credit-cards",
  operationId: "getCreditCards",
  summary: "«Кредитні картки»: each card's limit, utilisation and statement, and the totals (FIN-14)",
  access: { permission: "household.data.read", feature: FEATURE },
  request: {
    query: z.object({
      /** Closed cards too; they are never in the totals (FR 11). */
      includeClosed: z.enum(["true", "false"]).optional(),
    }),
  },
  response: {
    status: 200,
    description:
      "The totals in the profile currency at the dated NBU rate (fx-rates) and the cards in their own currency; amounts unrounded",
    schema: z.object({
      /** The profile currency. */
      currency: z.string(),
      overall: z.object({
        /** Owed on the open cards, an overpayment never lowering another card's debt; null — no rate at all. */
        debt: moneySchema.nullable(),
        /** The limits and the debt of the cards in the utilisation; null — no card has a limit and a rate. */
        limit: moneySchema.nullable(),
        limitedDebt: moneySchema.nullable(),
        utilisationPercent: z.number().int().nullable(),
        approximate: z.boolean(),
        /** FR 6: cards left out of the utilisation. */
        excluded: z.object({ withoutLimit: z.number().int(), unconverted: z.number().int() }),
      }),
      cards: z.array(creditCardSchema),
    }),
  },
  handler: async ({ query }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const view = await ctx.inHousehold((q) =>
      creditCards(deps, accountsListTx(q), ctx.principal.householdId, {
        includeClosed: query.includeClosed === "true",
      }),
    );
    return {
      currency: view.currency,
      overall: {
        ...view.overall,
        debt: maybeMoney(view.overall.debt),
        limit: maybeMoney(view.overall.limit),
        limitedDebt: maybeMoney(view.overall.limitedDebt),
      },
      cards: view.cards.map(presentCard),
    };
  },
});

const accountParams = z.object({ accountId: z.uuid() });

const statementAmount = z.object({ amount: typedAmount, currency }).strict();

export const saveCardStatementRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: "/v1/accounts/{accountId}/card-statement",
  operationId: "saveCardStatement",
  summary:
    "«Виписка» of a credit card as the user reads it from the bank (FIN-14 FR 3); the same statement date again replaces it. Records figures only: the product never pays (FR 7)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_POSTINGS_PENDING"],
  request: {
    params: accountParams,
    body: z
      .object({
        statementDate: isoDate,
        dueDate: isoDate,
        balance: statementAmount,
        minimumPayment: statementAmount,
      })
      .strict(),
  },
  response: { status: 200, description: "The statement and its state", schema: statementSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    // Read in its own transaction: the statement is module liabilities' row, written outside this module's.
    const { account, subaccounts } = await ctx.inHousehold(async (q) => {
      const tx = accountsTx(q);
      const found = await tx.account(caller.householdId, params.accountId);
      return {
        account: found,
        subaccounts: found ? await tx.subaccounts(caller.householdId, params.accountId) : [],
      };
    });
    const result = await saveCardStatement(deps, account, subaccounts[0], caller, body);
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    if (result.kind === "closed") throw new ApiProblem("ACCOUNT_CLOSED");
    if (result.kind === "not-ready") throw new ApiProblem("ACCOUNT_POSTINGS_PENDING");
    if (result.kind === "invalid") throw invalid(result.issues);
    return presentStatement(result.statement);
  },
});

/** A refusal of managing an account as the API answers it; nothing was written for any of them. */
function refusal(r: ManageRefusal): ApiProblem {
  switch (r.kind) {
    case "not-found":
      return new ApiProblem("NOT_FOUND");
    case "closed":
      return new ApiProblem("ACCOUNT_CLOSED");
    case "not-closed":
      return new ApiProblem("ACCOUNT_NOT_CLOSED");
    case "invalid":
      return invalid(r.issues);
    case "activity-after-close":
      return new ApiProblem("ACCOUNT_ACTIVITY_AFTER_CLOSE");
    case "balance-not-zero":
      return new ApiProblem("ACCOUNT_BALANCE_NOT_ZERO");
    case "postings-pending":
      return new ApiProblem("ACCOUNT_POSTINGS_PENDING");
  }
}

/**
 * FIN-01 EC4: the other modules' pending postings of the account first, before this module's transaction holds a
 * connection (the hand-off reads accounts' directory on this module's pool; #391 review B1). The account is looked up in
 * the caller's space before anything runs, in a read of its own: another space's or an unknown account is 404 and a
 * closed one 409, and nothing is settled for either (security review (a)). The closing checks it again under its lock.
 */
async function settleBeforeClosing(
  ctx: ProtectedContext,
  deps: AccountsServices["deps"],
  accountId: string,
): Promise<Settled> {
  const { householdId } = ctx.principal;
  const account = await ctx.inHousehold((q) => accountsTx(q).account(householdId, accountId));
  if (!account) throw refusal({ kind: "not-found" });
  if (account.status === "closed") throw refusal({ kind: "closed" });
  const settled = await settlePending(deps, householdId, accountId);
  if (settled.kind !== "settled") throw refusal(settled);
  return settled;
}

/** How many times a change that reads the balance settles the other modules' postings and tries again (row 198). */
const SETTLE_ATTEMPTS = 3;

/**
 * Row 198 (#409 items 1 and 4): a change that reads the account's balance — the closing, «Оновити залишок» — runs
 * after `settleBeforeClosing`, under the account's money lock. A transaction committed in between (it held that lock,
 * so the change waited for it) refuses it with `postings-pending`; then its hand-off is settled and the change runs
 * again, at most `SETTLE_ATTEMPTS` times in all, after which ACCOUNT_POSTINGS_PENDING answers (nothing was written).
 */
async function settledChange<R extends { readonly kind: string }>(
  ctx: ProtectedContext,
  deps: AccountsServices["deps"],
  accountId: string,
  change: (settled: Settled) => Promise<R>,
): Promise<R> {
  for (let attempt = 1; ; attempt++) {
    const result = await change(await settleBeforeClosing(ctx, deps, accountId));
    if (result.kind !== "postings-pending" || attempt >= SETTLE_ATTEMPTS) return result;
  }
}

/** The account after a change, as `GET` answers it. */
async function presentAccount(
  deps: AccountsServices["deps"],
  tx: ReturnType<typeof accountsTx>,
  householdId: string,
  accountId: string,
) {
  const view = await accountView(deps, tx, householdId, accountId);
  if (!view) throw new ApiProblem("INTERNAL");
  return present(view);
}

export const accountClosingRoute = defineRoute({
  module: MODULE,
  method: "GET",
  path: "/v1/accounts/{accountId}/closing",
  operationId: "getAccountClosing",
  summary: "The closing dialog: the account's balance on the closing date per currency (FIN-12 FR 7)",
  access: { permission: "household.data.write", feature: FEATURE },
  request: { params: accountParams, query: z.object({ closedOn: isoDate }) },
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_ACTIVITY_AFTER_CLOSE", "ACCOUNT_POSTINGS_PENDING"],
  response: {
    status: 200,
    description: "The balances on the closing date; `zero` — the account can close without a choice",
    schema: z.object({
      closedOn: z.string(),
      zero: z.boolean(),
      currencies: z.array(z.object({ currency: z.string(), balance: moneySchema })),
    }),
  },
  handler: async ({ params, query }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    await settleBeforeClosing(ctx, deps, params.accountId);
    const result = await ctx.inHousehold((q) =>
      closingPreview(deps, accountsTx(q), ctx.principal.householdId, params.accountId, query.closedOn),
    );
    if (result.kind !== "preview") throw refusal(result);
    return {
      closedOn: query.closedOn,
      zero: result.currencies.every((c) => c.balance.isZero()),
      currencies: result.currencies.map((c) => ({ currency: c.currency, balance: money(c.balance) })),
    };
  },
});

export const closeAccountRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/close",
  operationId: "closeAccount",
  summary:
    "«Закрити рахунок»: with a zero balance on the closing date, after a transfer or a write-off (FIN-12 FR 7)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  problems: [
    "ACCOUNT_CLOSED",
    "ACCOUNT_BALANCE_NOT_ZERO",
    "ACCOUNT_ACTIVITY_AFTER_CLOSE",
    "ACCOUNT_POSTINGS_PENDING",
  ],
  request: {
    params: accountParams,
    body: z
      .object({
        /** «Дата закриття»: from the opening date to today. */
        closedOn: isoDate,
        /** A balance that is not zero: «Перенести на інший рахунок» or «Списати коригуванням». */
        settlement: z
          .discriminatedUnion("kind", [
            z.object({ kind: z.literal("transfer"), toAccountId: z.uuid() }).strict(),
            z.object({ kind: z.literal("adjustment") }).strict(),
          ])
          .optional(),
      })
      .strict(),
  },
  response: { status: 200, description: "The closed account", schema: accountSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await settledChange(ctx, deps, params.accountId, (settled) =>
      ctx.inHousehold((q) =>
        closeAccount(
          deps,
          accountsTx(q),
          caller,
          params.accountId,
          { closedOn: body.closedOn, settlement: body.settlement ?? null },
          settled,
        ),
      ),
    );
    if (result.kind !== "account-closed") throw refusal(result);
    // The transfer or the write-off and the audit entries, after the commit (ARC-04 FR 2); the worker finishes them
    // if this fails, and the account answers as it is meanwhile (closed, its balance not moved yet).
    await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

export const reopenAccountRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/reopen",
  operationId: "reopenAccount",
  summary: "«Відкрити знову»: a closed account is active again (FIN-12 FR 9)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["ACCOUNT_NOT_CLOSED", "ACCOUNT_CLOSED"],
  request: { params: accountParams },
  response: { status: 200, description: "The account, active again", schema: accountSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) => reopenAccount(deps, accountsTx(q), caller, params.accountId));
    if (result.kind !== "reopened") throw refusal(result);
    await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

export const updateAccountBalanceRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/balance",
  operationId: "updateBalanceOfAccount",
  summary:
    "«Оновити залишок»: one adjustment of the difference against «Коригування», dated today (FIN-12 FR 14)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_POSTINGS_PENDING"],
  request: {
    params: accountParams,
    body: z
      .object({
        /** «Поточний залишок*» in a currency of the account; a card's and a loan's debt as a positive amount. */
        balance: z.object({ amount: typedAmount, currency }).strict(),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "The adjustment in effect and today's balance; `changed` false — the difference was zero",
    schema: z.object({
      changed: z.boolean(),
      adjustment: adjustmentSchema.nullable(),
      balance: moneySchema,
    }),
  },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await settledChange(ctx, deps, params.accountId, (settled) =>
      ctx.inHousehold((q) =>
        updateBalance(deps, accountsTx(q), caller, params.accountId, body.balance, settled),
      ),
    );
    if (result.kind !== "updated") throw refusal(result);
    // The adjustment, after the commit (ARC-04 FR 2). Once it is in the journal the answer is the journal's; while the
    // worker still has it, the change as written: the balance entered, no adjustment in effect yet.
    const now =
      result.handOff && (await handOffNow(ctx, deps, result.handOff))
        ? await ctx
            .inHousehold((q) =>
              balanceNow(deps, accountsTx(q), caller.householdId, params.accountId, body.balance.currency),
            )
            .catch(() => null)
        : null;
    return {
      changed: result.changed,
      adjustment: adjustmentOut(now ? now.adjustment : result.adjustment),
      balance: money(now ? now.balance : result.balance),
    };
  },
});

export const setOpeningBalanceRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/opening-balance",
  operationId: "setOpeningBalanceOfAccount",
  summary:
    "The balance today of an account created from a file: «Початковий залишок» on the date of its first transaction (FIN-01@main-flows FR 2)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_POSTINGS_PENDING"],
  request: {
    params: accountParams,
    body: z
      .object({
        /** «Залишок на сьогодні» in a currency of the account; a card's and a loan's debt as a positive amount. */
        balance: z.object({ amount: typedAmount, currency }).strict(),
      })
      .strict(),
  },
  response: { status: 200, description: "The account with its balances", schema: accountSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await settledChange(ctx, deps, params.accountId, (settled) =>
      ctx.inHousehold((q) =>
        setOpeningBalance(deps, accountsTx(q), caller, params.accountId, body.balance, settled),
      ),
    );
    if (result.kind !== "set") throw refusal(result);
    if (result.handOff) await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

export const deleteBalanceAdjustmentRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/accounts/{accountId}/balance-adjustments/{adjustmentId}",
  operationId: "deleteBalanceAdjustment",
  summary:
    "Deletes the adjustment of «Оновити залишок»: its reversal brings the previous balance back (FIN-04 FR 11)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["ACCOUNT_CLOSED"],
  request: { params: z.object({ accountId: z.uuid(), adjustmentId: z.uuid() }) },
  response: {
    status: 200,
    description: "Today's balance of the adjustment's currency",
    schema: z.object({ balance: moneySchema }),
  },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      deleteAdjustment(deps, accountsTx(q), caller, params.accountId, params.adjustmentId),
    );
    if (result.kind !== "deleted") throw refusal(result);
    const now = (await handOffNow(ctx, deps, result.handOff))
      ? await ctx
          .inHousehold((q) =>
            balanceNow(deps, accountsTx(q), caller.householdId, params.accountId, result.currency),
          )
          .catch(() => null)
      : null;
    return { balance: money(now ? now.balance : result.balance) };
  },
});

export const updateAccountRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/accounts/{accountId}",
  operationId: "updateAccount",
  summary:
    "«Налаштування» → «Основне»: rename the account or change its kind within its group (FIN-12 FR 4–6)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  problems: [
    "ACCOUNT_CLOSED",
    "ACCOUNT_KIND_OTHER_GROUP",
    "ACCOUNT_HAS_TRANSACTIONS",
    "ACCOUNT_POSTINGS_PENDING",
  ],
  request: {
    params: accountParams,
    // No owners or shares: the API has no way to change them (FIN-12 FR 13) — an unknown field is 400.
    body: z
      .object({
        /** «Назва*»: one line, 1–80 characters. */
        name: z
          .string()
          .max(ACCOUNT_NAME_MAX * 4)
          .optional(),
        /** «Тип» within the group: «Кредит» ↔ «Кредитна картка» only without transactions. */
        kind: z.enum(ACCOUNT_KINDS).optional(),
      })
      .strict(),
  },
  response: { status: 200, description: "The account after the change", schema: accountSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      updateAccountSettings(deps, accountsTx(q), caller, params.accountId, body),
    );
    switch (result.kind) {
      case "updated":
      case "unchanged":
        break;
      case "other-group":
        throw new ApiProblem("ACCOUNT_KIND_OTHER_GROUP");
      case "has-transactions":
        throw new ApiProblem("ACCOUNT_HAS_TRANSACTIONS");
      default:
        throw refusal(result);
    }
    // The liability's kind and the audit entry, after the commit (ARC-04 FR 2); the worker finishes them if this fails.
    if (result.kind === "updated")
      for (const handOff of result.handOffs) await handOffNow(ctx, deps, handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

export const updateAccountDisplayRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/accounts/{accountId}/display",
  operationId: "updateAccountDisplay",
  summary:
    "«Показ»: «Обране», «Приховати» and «Враховувати в net worth» — display flags only the user sets, also on a closed account (FIN-01 FR 20; FIN-12 FR 4, FR 8, FR 10, FR 11)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 1024,
  request: {
    params: accountParams,
    // An unknown field is 400; a field left out keeps its value, and at least one is named.
    body: z
      .object({
        /** true puts the account in «Обране», false takes it out. */
        favourite: z.boolean().optional(),
        /** «Приховати» (FIN-12@accounts FR 10): true hides the account, false shows it in its group again. */
        hidden: z.boolean().optional(),
        /** «Враховувати в net worth» (FIN-12@accounts FR 10): false takes the account out of net worth. */
        includeInNetWorth: z.boolean().optional(),
      })
      .strict()
      .refine(
        (b) => b.favourite !== undefined || b.hidden !== undefined || b.includeInNetWorth !== undefined,
        {
          message: "one of favourite, hidden, includeInNetWorth",
        },
      ),
  },
  response: { status: 200, description: "The account after the change", schema: accountSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      updateAccountDisplay(deps, accountsTx(q), caller, params.accountId, body),
    );
    if (result.kind === "not-found") throw new ApiProblem("NOT_FOUND");
    // The audit entry, after the commit (ARC-04 FR 2); the worker finishes it if this fails.
    if (result.kind === "updated") await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

export const reorderAccountsRoute = defineRoute({
  module: MODULE,
  method: "PUT",
  path: "/v1/accounts/order",
  operationId: "reorderAccounts",
  summary:
    "«Параметри» → «Змінити порядок»: «Власний порядок» of one group, kept on the server and the same on every device (FIN-12@PoC v2 FR 3, AC1)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 32 * 1024,
  request: {
    body: z
      .object({
        /** «Готівкові» or «Кредитні». */
        group: z.enum(["cash", "credit"]),
        /**
         * Every account of the group as `GET /v1/accounts?group=…&includeClosed=true` lists it (hidden and closed
         * accounts too), in the new order. An id outside the group is 400 `not_in_group` (an unknown id and another
         * space's answer alike); a group that has an account the request misses (added or changed since the list was
         * read) is 409 `VERSION_CONFLICT`, nothing changed.
         */
        accountIds: z.array(z.uuid()).max(ORDER_ACCOUNTS_MAX),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "The group's order as stored now",
    schema: z.object({ group: z.enum(["cash", "credit"]), accountIds: z.array(z.uuid()) }),
  },
  problems: ["VERSION_CONFLICT"],
  handler: async ({ body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      reorderAccounts(deps, accountsTx(q), caller, body.group, body.accountIds),
    );
    if (result.kind === "invalid") throw invalid([{ field: "accountIds", issue: result.issue }]);
    if (result.kind === "stale") throw new ApiProblem("VERSION_CONFLICT");
    // The audit entries, after the commit (ARC-04 FR 2); the worker finishes any that fails here.
    for (const handOff of result.handOffs) await handOffNow(ctx, deps, handOff);
    return { group: body.group, accountIds: [...result.accountIds] };
  },
});

export const updateAccountDetailsRoute = defineRoute({
  module: MODULE,
  method: "PATCH",
  path: "/v1/accounts/{accountId}/details",
  operationId: "updateAccountDetails",
  summary:
    "«Налаштування» → «Реквізити»: institution, IBAN or number (sealed, shown masked), note, card expiry, rate; a loan's rate and payment and a card's limit from today (FIN-12 FR 4, AC10)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 8 * 1024,
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_DUPLICATE"],
  request: {
    params: accountParams,
    // A field left out is not changed, null clears it (a loan's rate and payment cannot be cleared). An unknown field is 400.
    body: z
      .object({
        /** «Банк або установа»: name and country. */
        institution: optional(institutionInput),
        /** The last 4 characters, or a full IBAN or account number (sealed with the space's key, never answered). */
        number: optional(z.string().max(64)),
        /** «Нотатка»: up to 1 000 characters. */
        note: optional(z.string().max(NOTE_MAX * 4)),
        /** «Кредитна картка»: «Строк дії», YYYY-MM. */
        cardExpiry: optional(z.string().max(7).meta({ description: "YYYY-MM" })),
        /**
         * «Ощадний», «Депозит», «Кредит»: percent per year, 0–100, two decimals. A loan's applies from today (the
         * liability's dated terms, FIN-12 AC10).
         */
        annualRate: optional(z.string().max(10)),
        /** «Кредит»: «Щомісячний платіж», > 0 in the account's currency; applies from today. */
        monthlyPayment: optional(typedAmount),
        /** «Кредитна картка»: «Кредитний ліміт», ≥ 0 in the account's currency; null clears it; applies from today. */
        creditLimit: optional(typedAmount),
        /** «Кредит»: «Ставка змінна» (BUD-19 FR 9), true or false; applies from today with the other terms. */
        rateVariable: z.boolean().optional(),
      })
      .strict(),
  },
  response: { status: 200, description: "The account after the change", schema: accountSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    // One «today» for the check and the change: the terms are checked and applied from the same day (ACC-06 AC6).
    const today = await deps.today(caller.householdId);
    const result = await ctx.inHousehold((q) =>
      updateAccountDetails(deps, accountsTx(q), caller, params.accountId, body, today),
    );
    switch (result.kind) {
      case "updated":
        // The audit entry, after the commit (ARC-04 FR 2); the worker finishes it if this fails.
        await handOffNow(ctx, deps, result.handOff);
        break;
      case "unchanged":
        break;
      case "duplicate":
        throw new ApiProblem("ACCOUNT_DUPLICATE");
      default:
        throw refusal(result);
    }
    // A loan's or a card's terms: the liability's own change (its transaction, history and audit entry), checked in the
    // accounts transaction already; they apply from today (FIN-12 AC10).
    if (result.terms !== null) {
      const terms = await deps.liabilities.changeTerms(caller.householdId, {
        actorAccountId: caller.accountId,
        accountId: params.accountId,
        change: result.terms,
        validFrom: today,
      });
      if (terms.kind === "invalid") throw invalid(terms.issues);
      if (terms.kind === "not-found") throw new ApiProblem("INTERNAL");
    }
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

/** A refusal of adding or removing a currency as the API answers it; nothing was written for any of them. */
function currencyRefusal(r: CurrencyRefusal): ApiProblem {
  switch (r.kind) {
    case "duplicate":
      return new ApiProblem("ACCOUNT_DUPLICATE");
    case "main-currency":
      return new ApiProblem("ACCOUNT_MAIN_CURRENCY");
    case "has-transactions":
      return new ApiProblem("ACCOUNT_CURRENCY_HAS_TRANSACTIONS");
    default:
      return refusal(r);
  }
}

export const addAccountWalletRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/wallets",
  operationId: "addAccountWallet",
  summary:
    "«+ додати ще валюту» in «Основне»: a currency (wallet) of a current account with its opening balance and date (IMP-02 FR 15)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_DUPLICATE"],
  request: {
    params: accountParams,
    body: z
      .object({
        /** «Валюта» and «Залишок» — the opening balance, at most the currency's minor units. */
        balance: z.object({ amount: typedAmount, currency }).strict(),
        /** «На дату»: not before the account's opening, not after today. */
        balanceDate: isoDate,
      })
      .strict(),
  },
  response: { status: 200, description: "The account with the currency added", schema: accountSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      addCurrency(deps, accountsTx(q), caller, params.accountId, {
        currency: body.balance.currency,
        amount: body.balance.amount,
        date: body.balanceDate,
      }),
    );
    if (result.kind !== "added") throw currencyRefusal(result);
    // The ledger account, the opening balance and the audit entry, after the commit (ARC-04 FR 2); the worker
    // finishes them if this fails, and the account answers meanwhile with the new currency at 0.
    const done = await handOffNow(ctx, deps, result.handOff);
    const added = result.handOff.kind === "currency-changed" ? result.handOff.added : null;
    // Until the hand-off is done the new wallet has no ledger account: it answers as a ledger without it would, 0.
    const answering =
      done || !added
        ? deps
        : {
            ...deps,
            ledger: {
              ...deps.ledger,
              balanceAt: (householdId: string, ledgerAccountId: string, date: string) =>
                ledgerAccountId === added.ledgerAccountId
                  ? Promise.resolve(Money.zero(added.currency))
                  : deps.ledger.balanceAt(householdId, ledgerAccountId, date),
            },
          };
    return ctx.inHousehold((q) =>
      presentAccount(answering, accountsTx(q), caller.householdId, params.accountId),
    );
  },
});

export const removeAccountWalletRoute = defineRoute({
  module: MODULE,
  method: "DELETE",
  path: "/v1/accounts/{accountId}/wallets/{code}",
  operationId: "removeAccountWallet",
  summary:
    "Removes a currency (wallet) without transactions from an account; the main currency and one with transactions stay (IMP-02 FR 15)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: [
    "ACCOUNT_CLOSED",
    "ACCOUNT_MAIN_CURRENCY",
    "ACCOUNT_CURRENCY_HAS_TRANSACTIONS",
    "ACCOUNT_POSTINGS_PENDING",
  ],
  request: { params: z.object({ accountId: z.uuid(), code: currency }) },
  response: { status: 200, description: "The account without the currency", schema: accountSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      removeCurrency(deps, accountsTx(q), caller, params.accountId, params.code),
    );
    if (result.kind !== "removed") throw currencyRefusal(result);
    await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

/**
 * The other modules' pending postings of both accounts of a merge (FIN-01 EC4, row 198), before the accounts
 * transaction: the kept account is looked up first (another space's or an unknown one 404, a closed one 409); the
 * merged one is settled only when it is in the caller's space, else the merge answers `mergeAccountId: not_found`.
 */
async function settleBeforeMerge(
  ctx: ProtectedContext,
  deps: AccountsServices["deps"],
  accountId: string,
  mergeAccountId: string,
): Promise<{ readonly kept: Settled; readonly merged: Settled }> {
  const kept = await settleBeforeClosing(ctx, deps, accountId);
  const { householdId } = ctx.principal;
  const other = await ctx.inHousehold((q) => accountsTx(q).account(householdId, mergeAccountId));
  if (!other) return { kept, merged: { kind: "settled", ids: [] } };
  const merged = await settlePending(deps, householdId, mergeAccountId);
  if (merged.kind !== "settled") throw refusal(merged);
  return { kept, merged };
}

export const mergeAccountRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/merge",
  operationId: "mergeAccount",
  summary:
    "«Об'єднати з іншим рахунком»: the duplicate's transactions, with deduplication, and its transfers move to this account (FIN-12 FR 12)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED", "ACCOUNT_POSTINGS_PENDING"],
  request: {
    params: accountParams,
    body: z
      .object({
        /** The duplicate merged into this account, which is kept; it is closed and leaves every list. */
        mergeAccountId: z.uuid(),
        /**
         * Which opening balance stays when they differ: a manual and an imported account — `manual` (the dialog's
         * default), `import` or `sum`; two of one source — `kept` (the default), `merged` or `sum`. Without it and
         * with different openings: ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED.
         */
        openingBalance: z.enum(OPENING_CHOICES).optional(),
      })
      .strict(),
  },
  response: {
    status: 200,
    description: "The kept account after the merge, with the merge's warnings",
    schema: z.object({
      account: accountSchema,
      /**
       * `internal_transfers_dissolved` — transfers between the two accounts stopped being transfers (both sides are on
       * this account now; owner decision 2026-11-28); `count` of them. Empty — none, or a repeated request.
       */
      warnings: z.array(
        z.object({ code: z.enum(["internal_transfers_dissolved"]), count: z.number().int().positive() }),
      ),
    }),
  },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const input = { mergeAccountId: body.mergeAccountId, openingBalance: body.openingBalance ?? null };
    let result;
    // The warning's count, read before the merge (a guide: the move itself dissolves what is there then).
    let internal = 0;
    for (let attempt = 1; ; attempt++) {
      const settled = await settleBeforeMerge(ctx, deps, params.accountId, body.mergeAccountId);
      if (attempt === 1)
        for (const module of deps.mergeTransactions ?? [])
          internal += await module.internalTransfers(caller.householdId, [
            params.accountId,
            body.mergeAccountId,
          ]);
      result = await ctx.inHousehold((q) =>
        mergeAccounts(deps, accountsTx(q), caller, params.accountId, input, settled),
      );
      if (result.kind !== "postings-pending" || attempt >= SETTLE_ATTEMPTS) break;
    }
    if (result.kind === "opening-choice-required")
      throw new ApiProblem("ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED");
    if (result.kind !== "merged") throw refusal(result);
    // The transactions, the journal and the audit entry, after the commit (ARC-04 FR 2); else the worker's.
    if (result.handOff) await handOffNow(ctx, deps, result.handOff);
    const dissolved = result.handOff ? internal + result.handOff.dissolved : 0;
    const account = await ctx.inHousehold((q) =>
      presentAccount(deps, accountsTx(q), caller.householdId, params.accountId),
    );
    return {
      account,
      warnings: dissolved > 0 ? [{ code: "internal_transfers_dissolved" as const, count: dissolved }] : [],
    };
  },
});

function walletMoveRefusal(r: WalletMoveRefusal): ApiProblem {
  switch (r.kind) {
    case "main-currency":
      return new ApiProblem("ACCOUNT_MAIN_CURRENCY");
    case "expired":
      return new ApiProblem("ACCOUNT_WALLET_MOVE_EXPIRED");
    case "not-undoable":
      return new ApiProblem("ACCOUNT_WALLET_MOVE_NOT_UNDOABLE");
    default:
      return refusal(r);
  }
}

export const splitAccountWalletRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/wallets/{code}/split",
  operationId: "splitAccountWallet",
  summary:
    "«Винести в окремий рахунок»: a wallet of a multi-currency account with its transactions and balance becomes the account «<рахунок> · <валюта>» (IMP-02@main-flows FR 2, AC2)",
  // The new account is a create: `accounts.create`, as `POST /v1/accounts` and the import (#1853). Join and undo make no account.
  access: { permission: "accounts.create", feature: FEATURE },
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_MAIN_CURRENCY", "ACCOUNT_POSTINGS_PENDING"],
  request: { params: z.object({ accountId: z.uuid(), code: currency }) },
  response: {
    status: 200,
    description: "The new account, the account it left, and the undo (within 7 days)",
    schema: z.object({
      moveId: z.uuid(),
      /** The last moment «Скасувати» works. */
      undoableUntil: z.iso.datetime(),
      account: accountSchema,
      source: accountSchema,
    }),
  },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      splitWallet(deps, accountsTx(q), caller, params.accountId, params.code),
    );
    if (result.kind !== "split") throw walletMoveRefusal(result);
    // The transactions and the audit entries, after the commit (ARC-04 FR 2); the worker finishes them if this fails.
    await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold(async (q) => ({
      moveId: result.moveId,
      undoableUntil: undoableUntil(result.createdAtMs),
      account: await presentAccount(deps, accountsTx(q), caller.householdId, result.accountId),
      source: await presentAccount(deps, accountsTx(q), caller.householdId, params.accountId),
    }));
  },
});

export const joinAccountAsWalletRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/{accountId}/join",
  operationId: "joinAccountAsWallet",
  summary:
    "«Приєднати рахунок як гаманець»: an account with another currency becomes a wallet of this one; it is closed (IMP-02@main-flows FR 2)",
  access: { permission: "household.data.write", feature: FEATURE },
  bodyLimitBytes: 4 * 1024,
  problems: ["ACCOUNT_CLOSED", "ACCOUNT_POSTINGS_PENDING"],
  request: {
    params: accountParams,
    /** `accountId` — the account joined to this one. */
    body: z.object({ accountId: z.uuid() }).strict(),
  },
  response: { status: 200, description: "The account with the new wallet", schema: accountSchema },
  handler: async ({ params, body }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) =>
      joinAccount(deps, accountsTx(q), caller, params.accountId, body.accountId),
    );
    if (result.kind !== "joined") throw walletMoveRefusal(result);
    await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, params.accountId));
  },
});

export const undoWalletMoveRoute = defineRoute({
  module: MODULE,
  method: "POST",
  path: "/v1/accounts/wallet-moves/{moveId}/undo",
  operationId: "undoAccountWalletMove",
  summary:
    "«Скасувати» «Винести в окремий рахунок» within 7 days: the wallet goes back to its account (IMP-02@main-flows FR 2)",
  access: { permission: "household.data.write", feature: FEATURE },
  problems: ["ACCOUNT_WALLET_MOVE_EXPIRED", "ACCOUNT_WALLET_MOVE_NOT_UNDOABLE", "ACCOUNT_POSTINGS_PENDING"],
  request: { params: z.object({ moveId: z.uuid() }) },
  response: { status: 200, description: "The account the wallet is back on", schema: accountSchema },
  handler: async ({ params }, ctx) => {
    refuseScoped(ctx);
    const { deps } = await accountsServicesOnce(ctx);
    const caller = { householdId: ctx.principal.householdId, accountId: ctx.principal.userId };
    const result = await ctx.inHousehold((q) => undoWalletMove(deps, accountsTx(q), caller, params.moveId));
    if (result.kind !== "undone") throw walletMoveRefusal(result);
    await handOffNow(ctx, deps, result.handOff);
    return ctx.inHousehold((q) => presentAccount(deps, accountsTx(q), caller.householdId, result.accountId));
  },
});

export const accountsRoutes = [
  createAccountRoute,
  findDuplicateAccountRoute,
  searchBanksRoute,
  accountsSummaryRoute,
  listAccountsRoute,
  creditCardsRoute,
  saveCardStatementRoute,
  getAccountRoute,
  accountBalanceHistoryRoute,
  accountClosingRoute,
  closeAccountRoute,
  mergeAccountRoute,
  reopenAccountRoute,
  updateAccountBalanceRoute,
  setOpeningBalanceRoute,
  deleteBalanceAdjustmentRoute,
  updateAccountRoute,
  updateAccountDetailsRoute,
  updateAccountDisplayRoute,
  reorderAccountsRoute,
  addAccountWalletRoute,
  removeAccountWalletRoute,
  splitAccountWalletRoute,
  joinAccountAsWalletRoute,
  undoWalletMoveRoute,
];
