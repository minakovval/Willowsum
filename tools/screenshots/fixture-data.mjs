/**
 * Invented data for the fictional answers of the API (S1, `fixtures.mjs`): one household in EUR with five accounts, a
 * category tree, a dozen transactions of Nov–Dec 2026, a budget for December 2026, two goals, two debts and three regular
 * payments. Every name, amount and number is made up: no real person, bank or customer. The shapes follow the response
 * schemas of `packages/api-contract/openapi.json`; the test `test/fixtures-contract.test.mjs` checks every answer against its
 * schema, so a contract change fails there. Constants only: no clock, no random.
 */

/** A uuid the contract accepts (version 4 digit, variant 8): `uid("a1", 3)` → `a1000000-0000-4000-8000-000000000003`. */
const uid = (prefix, n) => `${prefix}000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount) => ({ amount, currency: "EUR" });
const uah = (amount) => ({ amount, currency: "UAH" });

export const CURRENCY = "EUR";
/** The period «now» is in: the page clock of the shots is 2026-12-10. */
export const PERIOD = "2026-12";

// ── Accounts ───────────────────────────────────────────────────────────────────────────────────────────────────────────
export const ACC = {
  main: uid("a1", 1),
  savings: uid("a1", 2),
  cash: uid("a1", 3),
  card: uid("a1", 4),
  loan: uid("a1", 5),
};

const noRate = { rateDate: null, approximate: false, restricted: false };

function account(over) {
  return {
    institution: null,
    number: null,
    status: "active",
    closedOn: null,
    source: "manual",
    updatedOn: "2026-12-09",
    favourite: false,
    hidden: false,
    includeInNetWorth: true,
    state: "active",
    inProfileCurrency: { total: over.currencies[0].equivalent, approximate: false, unavailableCount: 0 },
    creditCard: null,
    loan: null,
    ...over,
  };
}

export const ACCOUNTS = [
  account({
    id: ACC.main,
    kind: "current",
    group: "cash",
    name: "Щоденна картка",
    institution: { name: "Зразок-банк", country: "UA" },
    number: { last4: "4417", masked: "••4417" },
    source: "import",
    favourite: true,
    currencies: [{ currency: "EUR", amount: eur("2418.60"), equivalent: eur("2418.60"), ...noRate }],
  }),
  account({
    id: ACC.savings,
    kind: "savings",
    group: "cash",
    name: "Скарбничка",
    institution: { name: "Тест-банк", country: "UA" },
    number: { last4: "1180", masked: "••1180" },
    source: "import",
    updatedOn: "2026-12-08",
    currencies: [
      { currency: "UAH", amount: uah("412500.00"), equivalent: eur("9450.00"), rateDate: "2026-12-09", approximate: false, restricted: false },
    ],
  }),
  account({
    id: ACC.cash,
    kind: "cash",
    group: "cash",
    name: "Готівка вдома",
    updatedOn: "2026-12-05",
    currencies: [{ currency: "EUR", amount: eur("340.00"), equivalent: eur("340.00"), ...noRate }],
  }),
  account({
    id: ACC.card,
    kind: "credit-card",
    group: "credit",
    name: "Кредитна картка",
    institution: { name: "Зразок-банк", country: "UA" },
    number: { last4: "9026", masked: "••9026" },
    source: "import",
    currencies: [{ currency: "EUR", amount: eur("-620.40"), equivalent: eur("-620.40"), ...noRate }],
    creditCard: { creditLimit: eur("2000.00"), gracePeriodDays: 55, debt: eur("620.40"), available: eur("1379.60") },
  }),
  account({
    id: ACC.loan,
    kind: "loan",
    group: "credit",
    name: "Кредит на ремонт",
    institution: { name: "Тест-банк", country: "UA" },
    currencies: [{ currency: "EUR", amount: eur("-4150.00"), equivalent: eur("-4150.00"), ...noRate }],
    loan: { annualRate: "9.50", monthlyPayment: eur("310.00"), rateVariable: false, debt: eur("4150.00"), termsMissing: false },
  }),
];

const total = (amount) => ({ total: eur(amount), approximate: false, unavailableCount: 0 });
export const ACCOUNTS_SUMMARY = {
  currency: CURRENCY,
  moneyTogether: {
    total: eur("12208.60"),
    approximate: false,
    unavailableCount: 0,
    staleRateCount: 0,
    rate: { source: "Зразковий курс", date: "2026-12-09" },
    breakdown: [
      { currency: "EUR", amount: eur("2758.60"), equivalent: eur("2758.60"), rateDate: null, approximate: false, restricted: false, percent: 23 },
      { currency: "UAH", amount: uah("412500.00"), equivalent: eur("9450.00"), rateDate: "2026-12-09", approximate: false, restricted: false, percent: 77 },
    ],
  },
  cash: total("2758.60"),
  credit: { cardDebt: total("620.40"), loanDebt: total("4150.00") },
  sources: { import: 3, manual: 2 },
  netWorth: total("7438.20"),
  hidden: { cash: 0, credit: 0 },
};

// ── Categories ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const GROUP = {
  home: uid("9a", 1),
  food: uid("9a", 2),
  transport: uid("9a", 3),
  leisure: uid("9a", 4),
  income: uid("9a", 5),
  service: uid("9a", 6),
};
export const CAT = {
  rent: uid("c1", 1),
  utilities: uid("c1", 2),
  groceries: uid("c1", 3),
  cafe: uid("c1", 4),
  fuel: uid("c1", 5),
  transit: uid("c1", 6),
  travel: uid("c1", 7),
  cinema: uid("c1", 8),
  salary: uid("c1", 9),
  sideJob: uid("c1", 10),
  transfer: uid("c1", 11),
};

function category(groupId, id, name, kind, icon, color, over = {}) {
  return {
    id, groupId, systemKey: null, kind, name, renamed: false, icon, color, iconTone: "white", essential: kind === "expense" ? false : null,
    hidden: false, deletable: false, ...over,
  };
}
function group(id, kind, name, tone, categories) {
  return { id, systemKey: null, kind, name, renamed: false, tone, categories };
}

export const CATEGORIES = {
  groups: [
    group(GROUP.home, "expense", "Житло", "#5872D2", [
      category(GROUP.home, CAT.rent, "Оренда", "expense", "key-round", "#144097", { essential: true }),
      category(GROUP.home, CAT.utilities, "Комунальні", "expense", "zap", "#494BAB", { essential: true }),
    ]),
    group(GROUP.food, "expense", "Харчування", "#0E9161", [
      category(GROUP.food, CAT.groceries, "Продукти", "expense", "shopping-cart", "#045D2F", { essential: true }),
      category(GROUP.food, CAT.cafe, "Кафе і ресторани", "expense", "coffee", "#099673"),
    ]),
    group(GROUP.transport, "expense", "Транспорт", "#C77A0A", [
      category(GROUP.transport, CAT.fuel, "Пальне", "expense", "car", "#9A5A00"),
      category(GROUP.transport, CAT.transit, "Громадський транспорт", "expense", "shapes", "#B8860B", { iconTone: "ink" }),
    ]),
    group(GROUP.leisure, "expense", "Відпочинок", "#0F899B", [
      category(GROUP.leisure, CAT.travel, "Подорожі", "expense", "plane", "#05585E"),
      category(GROUP.leisure, CAT.cinema, "Кіно і розваги", "expense", "shapes", "#2A9DB0"),
    ]),
    group(GROUP.income, "income", "Дохід від роботи", "#BA4E84", [
      category(GROUP.income, CAT.salary, "Зарплата", "income", "wallet", "#7A165C"),
      category(GROUP.income, CAT.sideJob, "Підробіток", "income", "wallet", "#A33C7B"),
    ]),
    group(GROUP.service, "service", "Службові", "#9AA3AF", [
      category(GROUP.service, CAT.transfer, "Переказ", "service", "arrow-left-right", "#9DB2C8", { iconTone: "ink" }),
    ]),
  ],
};

// ── Transactions ───────────────────────────────────────────────────────────────────────────────────────────────────────
function tx(n, over) {
  return {
    id: uid("b1", n),
    accountId: ACC.main,
    type: "expense",
    status: "posted",
    source: "imported",
    hidden: false,
    split: null,
    transfer: null,
    mergedInto: null,
    mergedDuplicates: [],
    note: null,
    tags: [],
    oneOff: false,
    fromGoal: false,
    oneSidedTransfer: null,
    review: null,
    version: 1,
    recordedAt: `${over.date}T08:00:00.000Z`,
    bankDescription: null,
    balanceAfter: null,
    importedFrom: null,
    originalAmount: null,
    exchangeRate: null,
    valueDate: null,
    bankReference: null,
    bankFee: null,
    merchantName: null,
    pairAccount: null,
    // Same currency as the profile: the base amount is the amount itself, not converted.
    baseAmount: { amount: over.amount, converted: false, approximate: false, rate: null, unavailable: null },
    description: null,
    ...over,
  };
}

export const TRANSACTIONS = [
  tx(1, { date: "2026-12-09", amount: eur("-64.30"), counterparty: "Сільпо-Зразок", description: "Продукти на тиждень" }),
  tx(2, { date: "2026-12-08", amount: eur("-12.50"), counterparty: "Кав'ярня «Вишня»", description: "Кава та круасан" }),
  tx(3, { date: "2026-12-05", amount: eur("-45.00"), counterparty: "Пальне Експрес", description: "Заправка", accountId: ACC.card }),
  tx(4, { date: "2026-12-03", amount: eur("-850.00"), counterparty: "Орендодавець Т.", description: "Оренда за грудень", source: "manual" }),
  tx(5, { date: "2026-12-02", amount: eur("3200.00"), type: "income", counterparty: "ТОВ «Лінія»", description: "Зарплата за листопад" }),
  tx(6, { date: "2026-12-01", amount: eur("-78.90"), counterparty: "Комунальні послуги", description: "Світло й вода" }),
  tx(7, { date: "2026-11-28", amount: eur("-26.00"), counterparty: "Кіноцентр", description: "Квитки" }),
  tx(8, { date: "2026-11-25", amount: eur("-310.00"), counterparty: "Тест-банк", description: "Платіж за кредит", accountId: ACC.loan }),
  tx(9, { date: "2026-11-22", amount: eur("450.00"), type: "income", counterparty: "Підробіток: макети", description: "Замовлення №27" }),
  tx(10, { date: "2026-11-18", amount: eur("-58.20"), counterparty: "Сільпо-Зразок", description: "Продукти" }),
  tx(11, { date: "2026-11-12", amount: eur("-18.40"), counterparty: "Міський транспорт", description: "Проїзний" }),
  tx(12, { date: "2026-11-05", amount: eur("-120.00"), counterparty: "Готівка", description: "Зняття готівки", accountId: ACC.main }),
];

/** The detail of a transaction of the list: the same record without the list-only fields. */
export function transactionDetail(transactionId) {
  const { merchantName, pairAccount, baseAmount, ...detail } = TRANSACTIONS.find((t) => t.id === transactionId) ?? TRANSACTIONS[0];
  void merchantName; void pairAccount; void baseAmount;
  return detail;
}

/** The detail of an account of the list. */
export function accountDetail(accountId) {
  const { updatedOn, inProfileCurrency, currencies, ...a } = ACCOUNTS.find((x) => x.id === accountId) ?? ACCOUNTS[0];
  void updatedOn; void inProfileCurrency;
  return {
    ...a,
    note: null,
    openedOn: "2026-01-01",
    owners: [],
    adjustments: [],
    savings: null,
    deposit: null,
    currencies: currencies.map((c) => ({ currency: c.currency, balance: c.amount, balanceDate: "2026-12-10", balanceSet: true, statement: null })),
  };
}

const sumOf = (amount, over = {}) => ({ total: eur(amount), converted: false, approximate: false, nearestRateCount: 0, rateSources: [], partial: false, noRateCount: 0, ...over });
export const TRANSACTIONS_PAGE = {
  items: TRANSACTIONS,
  page: 1,
  pageSize: 25,
  count: TRANSACTIONS.length,
  from: 1,
  to: TRANSACTIONS.length,
  summary: { currency: CURRENCY, income: sumOf("3650.00"), expense: sumOf("-1583.30"), difference: sumOf("2066.70") },
};

// ── Budget (December 2026) ─────────────────────────────────────────────────────────────────────────────────────────────
const LIMITS = [
  [CAT.rent, "850.00", "850.00", true],
  [CAT.utilities, "120.00", "78.90", true],
  [CAT.groceries, "420.00", "322.50", true],
  [CAT.cafe, "90.00", "94.60", false],
  [CAT.fuel, "110.00", "45.00", false],
  [CAT.transit, "40.00", "18.40", false],
  [CAT.travel, "150.00", "0.00", false],
  [CAT.cinema, "60.00", "26.00", false],
];
const GROUP_OF = Object.fromEntries(CATEGORIES.groups.flatMap((g) => g.categories.map((c) => [c.id, g.id])));

export const BUDGET = {
  budget: {
    id: uid("d1", 1),
    currency: CURRENCY,
    firstPeriod: "2026-09",
    proportional: null,
    incomePlan: eur("3650.00"),
    incomePlans: [
      { categoryId: CAT.salary, amount: eur("3200.00") },
      { categoryId: CAT.sideJob, amount: eur("450.00") },
    ],
    limits: LIMITS.map(([categoryId, limit]) => ({ categoryId, amount: eur(limit) })),
    rates: [],
    createdOn: "2026-09-02",
    version: 4,
  },
};

const limitsTotal = "1840.00";
const spentTotal = "1455.40";
export const BUDGET_PERIOD = {
  period: PERIOD,
  mode: "current",
  currency: CURRENCY,
  incomePlan: eur("3650.00"),
  plannedSavings: eur("400.00"),
  incomeCategories: [
    { categoryId: CAT.salary, plan: eur("3200.00"), actual: eur("3200.00"), inBudgetCurrency: null },
    { categoryId: CAT.sideJob, plan: eur("450.00"), actual: eur("0.00"), inBudgetCurrency: null },
  ],
  proportional: null,
  incomeActual: eur("3200.00"),
  rates: [],
  groups: CATEGORIES.groups
    .filter((g) => g.kind === "expense")
    .map((g) => ({
      groupId: g.id,
      categories: LIMITS.filter(([id]) => GROUP_OF[id] === g.id).map(([categoryId, limit, spent, mandatory]) => ({
        categoryId,
        groupId: g.id,
        mandatory,
        limit: eur(limit),
        spent: eur(spent),
        remaining: eur((Number(limit) - Number(spent)).toFixed(2)),
        inBudgetCurrency: null,
      })),
    })),
  outsidePlan: { categories: [], total: null },
  totals: { limits: eur(limitsTotal), spent: eur(spentTotal), remaining: eur((Number(limitsTotal) - Number(spentTotal)).toFixed(2)) },
  summary: {
    spent: eur(spentTotal),
    limits: eur(limitsTotal),
    overspend: { amount: eur("4.60"), count: 1 },
    optionalLimits: eur("450.00"),
    mandatoryRemaining: eur("189.60"),
    unpaidRecurring: eur("62.00"),
    mandatoryNeeded: eur("251.60"),
    free: eur("1738.60"),
  },
  expectedPayments: { categories: [{ categoryId: CAT.utilities, amount: eur("62.00") }], total: eur("62.00") },
  approximate: { nearestRateCount: 0, unavailableCount: 0 },
};

export const BUDGET_SUMMARY = {
  period: PERIOD,
  currency: CURRENCY,
  window: { from: "2026-12-01", to: "2026-12-31" },
  income: { actual: eur("3200.00"), plan: eur("3650.00"), difference: eur("-450.00") },
  expenses: { actual: eur(spentTotal), plan: eur(limitsTotal), difference: eur("384.60") },
  netFlow: eur("1744.60"),
  savingsRate: "54.5",
  regularPayments: {
    count: 3,
    paid: 2,
    late: 0,
    missed: 0,
    items: [
      { paymentId: uid("e1", 1), categoryId: CAT.rent, dueOn: "2026-12-03", expected: eur("850.00"), status: "paid", paidOn: "2026-12-03", overdueDays: null },
      { paymentId: uid("e1", 2), categoryId: CAT.utilities, dueOn: "2026-12-15", expected: eur("62.00"), status: "expected", paidOn: null, overdueDays: null },
      { paymentId: uid("e1", 3), categoryId: CAT.cinema, dueOn: "2026-12-04", expected: eur("9.99"), status: "paid", paidOn: "2026-12-04", overdueDays: null },
    ],
  },
  approximate: { nearestRateCount: 0, unavailableCount: 0 },
};

export const SPENDABLE = {
  period: PERIOD,
  currency: CURRENCY,
  daysLeft: 21,
  figures: {
    amount: eur("1738.60"),
    daily: eur("82.79"),
    overspend: null,
    income: { plan: eur("3650.00"), actual: eur("3200.00"), expected: eur("450.00"), stillExpected: eur("450.00"), value: eur("3650.00"), pending: false },
    spent: { total: eur(spentTotal), limited: eur(spentTotal), outsidePlan: eur("0.00") },
    regularPayments: { items: [], total: eur("62.00") },
    goals: {
      items: [{ goalId: uid("f1", 1), planned: eur("200.00"), contributed: eur("200.00"), amount: eur("0.00") }],
      total: eur("0.00"),
    },
    plannedExpenses: { items: [], total: eur("0.00") },
    mandatory: { categories: [{ categoryId: CAT.utilities, amount: eur("41.10") }], total: eur("189.60") },
    mini: [
      { row: "income", amount: eur("3650.00") },
      { row: "spent", amount: eur(spentTotal) },
      { row: "regular", amount: eur("62.00") },
      { row: "goals", amount: eur("0.00") },
      { row: "mandatory", amount: eur("189.60") },
    ],
  },
  unavailable: [],
  rates: [],
  approximate: { nearestRateCount: 0, unavailableCount: 0, obligations: false, incomes: false, goals: false, plannedExpenses: false },
};

// ── Space, features, small lists ───────────────────────────────────────────────────────────────────────────────────────
export const SPACE = { name: "Мій простір", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv", idleTimeoutMinutes: 15 };
export const FEATURES = {
  features: [
    "accounts.manual", "identity.sign-in", "identity.profile", "household.core", "transactions.manual", "transactions.states",
    "transactions.transfers", "transactions.review", "categories.tree", "categorization.rules", "recurring.payments", "goals.savings",
    "budget.period", "budget.trend", "budget.plan", "budget.compare", "budget.spendable", "budget.summary", "debts.payoff",
  ],
};
export const PERMISSIONS = { role: "owner", scoped: false, permissions: ["household.data.read", "household.data.write", "household.clear-data"] };
export const PROFILE = { name: "Олена Синтетична", email: "olena@example.test", locale: "uk-UA", timeZone: "Europe/Kyiv" };
export const REVIEW_COUNT = {
  count: 3,
  unreviewed: {
    approximate: false,
    converted: true,
    currency: "EUR",
    nearestRateCount: 0,
    noRateCount: 0,
    partial: false,
    rateSources: [],
    total: { amount: "120.50", currency: "EUR" },
  },
};

// ── Category of each transaction (`GET /v1/transactions/{id}/category`) ───────────────────────────────────────────────
const CATEGORY_OF = [CAT.groceries, CAT.cafe, CAT.fuel, CAT.rent, CAT.salary, CAT.utilities, CAT.cinema, null, CAT.sideJob, CAT.groceries, CAT.transit, CAT.transfer];
const SOURCE_OF = ["rule", "merchant", "rule", "manual", "manual", "rule", "dictionary", "none", "manual", "rule", "dictionary", "manual"];
/** The category answer for a transaction id of `TRANSACTIONS`; an unknown id is uncategorised. */
export function transactionCategory(transactionId) {
  const at = TRANSACTIONS.findIndex((t) => t.id === transactionId);
  return { transactionId, categoryId: at < 0 ? null : CATEGORY_OF[at], source: at < 0 ? "none" : SOURCE_OF[at] };
}

// ── Regular payments ───────────────────────────────────────────────────────────────────────────────────────────────────
const payment = (n, over) => ({
  id: uid("e1", n), type: "expense", frequency: "month", anchorDate: "2026-09-03", endDate: null, categoryId: null, accountId: ACC.main,
  subscription: false, variable: false, merchantId: null, source: "manual", createdOn: "2026-09-02", version: 1, holds: [], ...over,
});
export const RECURRING_PAYMENTS = {
  items: [
    payment(1, { name: "Оренда квартири", expectedAmount: eur("850.00"), nextDate: "2027-01-03", categoryId: CAT.rent }),
    payment(2, { name: "Комунальні послуги", expectedAmount: eur("62.00"), nextDate: "2026-12-15", categoryId: CAT.utilities, variable: true }),
    payment(3, { name: "Потоковий кінотеатр", expectedAmount: eur("9.99"), nextDate: "2027-01-04", categoryId: CAT.cinema, subscription: true, anchorDate: "2026-06-04" }),
    payment(4, { name: "Підробіток: супровід сайту", type: "income", expectedAmount: eur("450.00"), nextDate: "2026-12-22", categoryId: CAT.sideJob, anchorDate: "2026-10-22" }),
  ],
};
const charge = (n, dueOn, expected, status, paidOn, name, type = "expense") => ({
  kind: "payment", paymentId: uid("e1", n), accountId: ACC.main, name, type, subscription: n === 3, variable: n === 2, dueOn,
  expectedAmount: eur(expected), status, overdueDays: null, transactionId: null, paidOn, counted: true, interest: null,
});
export const RECURRING_MONTH = {
  month: PERIOD,
  from: "2026-12-01",
  to: "2026-12-31",
  items: [
    charge(1, "2026-12-03", "850.00", "paid", "2026-12-03", "Оренда квартири"),
    charge(3, "2026-12-04", "9.99", "paid", "2026-12-04", "Потоковий кінотеатр"),
    charge(2, "2026-12-15", "62.00", "expected", null, "Комунальні послуги"),
    charge(4, "2026-12-22", "450.00", "expected", null, "Підробіток: супровід сайту", "income"),
  ],
};
/** The charges of one payment in December 2026 (`GET /v1/recurring/payments/{id}/charges`): a paid one before today and the next. */
const chargesOf = (paymentId) =>
  RECURRING_MONTH.items
    .filter((c) => c.paymentId === paymentId)
    .map((c) => ({ dueOn: c.dueOn, expectedAmount: c.expectedAmount, status: c.status, transactionId: null, paidOn: c.paidOn, amount: c.paidOn ? c.expectedAmount : null, overdueDays: null, markedOn: null, approximate: false, amountChange: null }));
const lastOf = (items) => items.filter((c) => c.paidOn).at(-1) ?? null;
const nextOf = (items) => items.find((c) => !c.paidOn) ?? null;
export const RECURRING_STATUSES = {
  items: RECURRING_PAYMENTS.items.map((p) => {
    const items = chargesOf(p.id);
    return { paymentId: p.id, state: "active", hold: null, expectedAmount: p.expectedAmount, amountChange: null, missesInRow: 0, approximate: false, lastCharge: lastOf(items), nextCharge: nextOf(items) };
  }),
};
/** `GET /v1/recurring/payments/{paymentId}/charges` for a payment of `RECURRING_PAYMENTS`; an unknown id has no charges. */
export function recurringCharges(paymentId) {
  const items = chargesOf(paymentId);
  const p = RECURRING_PAYMENTS.items.find((x) => x.id === paymentId);
  return { paymentId, state: "active", hold: null, expectedAmount: p ? p.expectedAmount : eur("0.00"), amountChange: null, missesInRow: 0, approximate: false, lastCharge: lastOf(items), nextCharge: nextOf(items), items };
}

// ── Goals ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const goal = (n, over) => ({
  id: uid("f1", n), emergencyMonths: null, part: { kind: "envelope", accountId: null, startAmount: eur("0.00"), freeBalance: null },
  achieved: false, overTarget: null, overdue: false, canContribute: true, contributions: [], spends: [], createdOn: "2026-09-05", version: 2, ...over,
});
export const GOALS = {
  goals: [
    goal(1, {
      template: "travel", name: "Подорож до моря", target: eur("1500.00"), targetDate: "2027-06-30", collected: eur("620.00"), progressPercent: "41.3",
      requiredMonthly: eur("110.00"), pace: eur("200.00"), forecastDate: "2027-04-15", contributedThisMonth: eur("200.00"),
      contributions: [{ id: uid("f2", 1), amount: eur("200.00"), date: "2026-12-02" }],
    }),
    goal(2, {
      template: "emergency", name: "Подушка безпеки", target: eur("6000.00"), emergencyMonths: 3, targetDate: null, collected: eur("3600.00"),
      progressPercent: "60.0", requiredMonthly: null, pace: eur("150.00"), forecastDate: "2028-04-01", contributedThisMonth: eur("0.00"),
      part: { kind: "account", accountId: ACC.savings, startAmount: eur("3000.00"), freeBalance: eur("5850.00") },
    }),
  ],
};

// ── Debts ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
const schedule = (rows) => rows.map(([month, balance]) => ({ month, balance: eur(balance) }));
export const DEBTS = {
  debts: [
    {
      accountId: ACC.loan, kind: "loan", name: "Кредит на ремонт", balance: eur("4150.00"), annualRate: "9.50", monthlyPayment: eur("310.00"),
      cardMonthlyAmount: null, termsMissing: false,
      base: {
        status: "paid", months: 14, payoffMonth: "2028-02", totalInterest: eur("262.40"),
        schedule: schedule([["2026-12", "4150.00"], ["2027-06", "2330.00"], ["2027-12", "480.00"], ["2028-02", "0.00"]]), cappedOneOffs: [],
      },
      note: null, progress: { paidPercent: 31, remainingMonths: 14, plan: { status: "none", amount: null } }, plan: null,
    },
    {
      accountId: ACC.card, kind: "credit-card", name: "Кредитна картка", balance: eur("620.40"), annualRate: "24.00", monthlyPayment: null,
      cardMonthlyAmount: eur("120.00"), termsMissing: false,
      base: {
        status: "paid", months: 6, payoffMonth: "2027-06", totalInterest: eur("38.10"),
        schedule: schedule([["2026-12", "620.40"], ["2027-03", "270.00"], ["2027-06", "0.00"]]), cappedOneOffs: [],
      },
      note: null, progress: { paidPercent: 12, remainingMonths: 6, plan: { status: "none", amount: null } }, plan: null,
    },
  ],
  inReporting: { currency: CURRENCY, debt: eur("4770.40"), monthlyPayments: eur("430.00"), approximate: false, unavailableCount: 0 },
};

// ── Budget extras ──────────────────────────────────────────────────────────────────────────────────────────────────────
export const BUDGET_ACCOUNTS = {
  accounts: ACCOUNTS.map((a) => ({ accountId: a.id, kind: a.kind, status: "active", included: a.kind !== "loan" })),
};
const trendMonth = (period, mode, plan, spent, income) => ({ period, mode, plan: plan && eur(plan), spent: spent && eur(spent), income: income && eur(income) });
export const BUDGET_TREND = {
  currency: CURRENCY,
  months: [
    trendMonth("2026-09", "past", "1700.00", "1612.40", "3650.00"),
    trendMonth("2026-10", "past", "1780.00", "1894.10", "3650.00"),
    trendMonth("2026-11", "past", "1840.00", "1702.80", "3650.00"),
  ],
  approximate: { nearestRateCount: 0, unavailableCount: 0 },
};
export const TAGS = { items: [{ id: uid("a2", 1), name: "відпустка", count: 2 }, { id: uid("a2", 2), name: "сімейне", count: 5 }] };

// ── Debt calculations (read-like POSTs of the «План погашення» and «Стратегія» tabs) ─────────────────────────────────────
const loanBase = DEBTS.debts[0].base;
/** `POST /v1/debts/{accountId}/scenario`: the base schedule and one with an extra monthly payment. */
export const DEBT_SCENARIO = {
  base: loanBase,
  scenario: { status: "paid", months: 11, payoffMonth: "2027-11", totalInterest: eur("201.30"), schedule: schedule([["2026-12", "4150.00"], ["2027-06", "1810.00"], ["2027-11", "0.00"]]), cappedOneOffs: [] },
  note: null,
  saving: { months: 3, interest: eur("61.10") },
};
/** `POST /v1/debts/strategy`: avalanche and snowball for the two debts. */
export const DEBT_STRATEGY = {
  avalanche: { status: "paid", months: 13, payoffMonth: "2028-01", totalInterest: eur("281.60"), debts: [{ accountId: ACC.card, months: 5, payoffMonth: "2027-05" }, { accountId: ACC.loan, months: 13, payoffMonth: "2028-01" }] },
  snowball: { status: "paid", months: 13, payoffMonth: "2028-01", totalInterest: eur("284.90"), debts: [{ accountId: ACC.card, months: 5, payoffMonth: "2027-05" }, { accountId: ACC.loan, months: 13, payoffMonth: "2028-01" }] },
  included: [ACC.loan, ACC.card],
  excluded: [],
};
