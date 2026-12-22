import * as d from "./fixture-data.mjs";

/**
 * The fictional answers of the API for the shots (S1): the page never reaches a real server. Every answer is a constant
 * (no clock, no random). The data is in `fixture-data.mjs`: one invented household, its accounts, categories, transactions,
 * budget and so on. Each answer names the contract path it stands for (`contract`); `test/fixtures-contract.test.mjs`
 * validates its body against that response schema of `packages/api-contract/openapi.json`, so a contract change fails
 * the test. An address with no answer gets 404 `NOT_FOUND` and the page shows its own error state.
 */
export const PERSON = { name: "Олена Синтетична", email: "olena@example.test" };

const problem = (status, code) => ({ status, body: { type: "about:blank", title: code, status, code } });
const ok = (body) => ({ status: 200, body });

/**
 * `{ method, path (regex of the pathname), contract (path in openapi.json, null = no schema), answer }`; the first match
 * wins; an `answer` may be a function of the regex match (an id in the address). A period in the address (`/v1/budget/periods/2026-12`) gets the December 2026 answer whatever it is.
 */
export const ANSWERS = [
  { method: "GET", path: /^\/v1\/session$/, contract: "/v1/session", answer: ok(PERSON) },
  { method: "POST", path: /^\/v1\/session\/refresh$/, contract: null, answer: { status: 204 } },
  { method: "GET", path: /^\/v1\/space$/, contract: "/v1/space", answer: ok(d.SPACE) },
  { method: "GET", path: /^\/v1\/profile$/, contract: "/v1/profile", answer: ok(d.PROFILE) },
  { method: "GET", path: /^\/v1\/me\/features$/, contract: "/v1/me/features", answer: ok(d.FEATURES) },
  { method: "GET", path: /^\/v1\/me\/permissions$/, contract: "/v1/me/permissions", answer: ok(d.PERMISSIONS) },
  { method: "GET", path: /^\/v1\/accounts$/, contract: "/v1/accounts", answer: ok({ items: d.ACCOUNTS, nextCursor: null }) },
  { method: "GET", path: /^\/v1\/accounts\/summary$/, contract: "/v1/accounts/summary", answer: ok(d.ACCOUNTS_SUMMARY) },
  { method: "GET", path: /^\/v1\/categories$/, contract: "/v1/categories", answer: ok(d.CATEGORIES) },
  { method: "GET", path: /^\/v1\/transactions$/, contract: "/v1/transactions", answer: ok(d.TRANSACTIONS_PAGE) },
  // E-4 «Деталь транзакції» (S1): the detail of a transaction of the list (its detail has no merchantName, pairAccount, baseAmount).
  { method: "GET", path: /^\/v1\/transactions\/([^/]+)$/, contract: "/v1/transactions/{transactionId}", answer: ([, id]) => ok(d.transactionDetail(id)) },
  { method: "GET", path: /^\/v1\/accounts\/banks$/, contract: "/v1/accounts/banks", answer: ok(d.BANKS) },
  { method: "GET", path: /^\/v1\/accounts\/([^/]+)$/, contract: "/v1/accounts/{accountId}", answer: ([, id]) => ok(d.accountDetail(id)) },
  { method: "GET", path: /^\/v1\/transaction-review$/, contract: "/v1/transaction-review", answer: ok(d.REVIEW_COUNT) },
  { method: "GET", path: /^\/v1\/budget$/, contract: "/v1/budget", answer: ok(d.BUDGET) },
  { method: "GET", path: /^\/v1\/budget\/periods\/[^/]+$/, contract: "/v1/budget/periods/{period}", answer: ok(d.BUDGET_PERIOD) },
  { method: "GET", path: /^\/v1\/budget\/periods\/[^/]+\/summary$/, contract: "/v1/budget/periods/{period}/summary", answer: ok(d.BUDGET_SUMMARY) },
  { method: "GET", path: /^\/v1\/budget\/periods\/[^/]+\/spendable$/, contract: "/v1/budget/periods/{period}/spendable", answer: ok(d.SPENDABLE) },
  { method: "GET", path: /^\/v1\/transactions\/([^/]+)\/category$/, contract: "/v1/transactions/{transactionId}/category", answer: ([, id]) => ok(d.transactionCategory(id)) },
  { method: "GET", path: /^\/v1\/transaction-tags$/, contract: "/v1/transaction-tags", answer: ok(d.TAGS) },
  { method: "GET", path: /^\/v1\/budget\/accounts$/, contract: "/v1/budget/accounts", answer: ok(d.BUDGET_ACCOUNTS) },
  { method: "GET", path: /^\/v1\/budget\/trend$/, contract: "/v1/budget/trend", answer: ok(d.BUDGET_TREND) },
  { method: "GET", path: /^\/v1\/recurring\/payments$/, contract: "/v1/recurring/payments", answer: ok(d.RECURRING_PAYMENTS) },
  { method: "GET", path: /^\/v1\/recurring\/months\/[^/]+$/, contract: "/v1/recurring/months/{month}", answer: ok(d.RECURRING_MONTH) },
  { method: "GET", path: /^\/v1\/recurring\/statuses$/, contract: "/v1/recurring/statuses", answer: ok(d.RECURRING_STATUSES) },
  { method: "GET", path: /^\/v1\/recurring\/payments\/([^/]+)\/charges$/, contract: "/v1/recurring/payments/{paymentId}/charges", answer: ([, id]) => ok(d.recurringCharges(id)) },
  { method: "GET", path: /^\/v1\/goals$/, contract: "/v1/goals", answer: ok(d.GOALS) },
  { method: "GET", path: /^\/v1\/debts$/, contract: "/v1/debts", answer: ok(d.DEBTS) },
  { method: "POST", path: /^\/v1\/debts\/strategy$/, contract: "/v1/debts/strategy", answer: ok(d.DEBT_STRATEGY) },
  { method: "POST", path: /^\/v1\/debts\/[^/]+\/scenario$/, contract: "/v1/debts/{accountId}/scenario", answer: ok(d.DEBT_SCENARIO) },
  { method: "GET", path: /^\/v1\/budget\/plan-grid$/, contract: "/v1/budget/plan-grid", answer: ok(d.PLAN_GRID) },
  { method: "GET", path: /^\/v1\/budget\/compare$/, contract: "/v1/budget/compare", answer: ok(d.BUDGET_COMPARE) },
  { method: "GET", path: /^\/v1\/cashflow$/, contract: "/v1/cashflow", answer: ok(d.CASHFLOW) },
  { method: "GET", path: /^\/v1\/transaction-review\/merchant-groups$/, contract: "/v1/transaction-review/merchant-groups", answer: ok(d.MERCHANT_GROUPS) },
  { method: "GET", path: /^\/v1\/merchants$/, contract: "/v1/merchants", answer: ok(d.MERCHANTS) },
  { method: "GET", path: /^\/v1\/transactions\/([^/]+)\/merchant$/, contract: "/v1/transactions/{transactionId}/merchant", answer: ([, id]) => ok(d.transactionMerchant(id)) },
  { method: "GET", path: /^\/v1\/transfer-proposals$/, contract: "/v1/transfer-proposals", answer: ok(d.TRANSFER_PROPOSALS) },
  { method: "GET", path: /^\/v1\/transfer-pairs$/, contract: "/v1/transfer-pairs", answer: ok(d.TRANSFER_PAIRS) },
  { method: "GET", path: /^\/v1\/pair-totals$/, contract: "/v1/pair-totals", answer: ok(d.PAIR_TOTALS) },
  { method: "GET", path: /^\/v1\/one-sided-transfers$/, contract: "/v1/one-sided-transfers", answer: ok(d.ONE_SIDED) },
  { method: "GET", path: /^\/v1\/duplicate-proposals$/, contract: "/v1/duplicate-proposals", answer: ok(d.DUPLICATE_PROPOSALS) },
  { method: "GET", path: /^\/v1\/category-rules$/, contract: "/v1/category-rules", answer: ok(d.CATEGORY_RULES) },
  { method: "GET", path: /^\/v1\/category-rule-runs$/, contract: "/v1/category-rule-runs", answer: ok(d.CATEGORY_RULE_RUNS) },
  { method: "GET", path: /^\/v1\/category-rule-derivations$/, contract: "/v1/category-rule-derivations", answer: ok(d.CATEGORY_RULE_DERIVATIONS) },
  { method: "GET", path: /^\/v1\/import\/batches$/, contract: "/v1/import/batches", answer: ok(d.IMPORT_BATCHES) },
  { method: "GET", path: /^\/v1\/import\/draft$/, contract: "/v1/import/draft", answer: ok(d.IMPORT_DRAFT) },
  { method: "GET", path: /^\/v1\/import\/history$/, contract: "/v1/import/history", answer: ok(d.IMPORT_HISTORY) },
  { method: "GET", path: /^\/v1\/import\/recipes$/, contract: "/v1/import/recipes", answer: ok(d.IMPORT_RECIPES) },
  { method: "GET", path: /^\/v1\/recurring\/proposals$/, contract: "/v1/recurring/proposals", answer: ok(d.RECURRING_PROPOSALS) },
  { method: "GET", path: /^\/v1\/space\/clear-data$/, contract: "/v1/space/clear-data", answer: ok(d.CLEAR_DATA) },
  { method: "GET", path: /^\/v1\/saved-views$/, contract: "/v1/saved-views", answer: ok(d.SAVED_VIEWS) },
  { method: "GET", path: /^\/v1\/list-columns\/liabilities$/, contract: "/v1/list-columns/{list}", answer: ok(d.LIST_COLUMNS) },
  { method: "GET", path: /^\/v1\/transaction-review\/ungrouped\/transactions$/, contract: "/v1/transaction-review/ungrouped/transactions", answer: ok(d.UNGROUPED) },
  { method: "GET", path: /^\/v1\/category-rules\/merge-groups$/, contract: "/v1/category-rules/merge-groups", answer: ok(d.MERGE_GROUPS) },
  // Any other read: an empty list, so a page without its own answer shows its empty state (not null: no schema).
  // capture.mjs names the reads that fall here: a page that needs another shape throws, and the run fails on it.
  { method: "GET", path: /^\/v1\//, contract: null, answer: ok({ items: [], data: [], total: 0, nextCursor: null }) },
];
const FALLBACK = ANSWERS.at(-1);
const answerOf = (method, pathname) => ANSWERS.find((a) => a.method === method && a.path.test(pathname));

/** True when a read has no answer of its own and gets the empty list. */
export const isUnmocked = (method, pathname) => answerOf(method, pathname) === FALLBACK;

/** The answer for a request; no match → 404. */
export function answerFor(method, pathname) {
  for (const a of ANSWERS) {
    const match = a.method === method ? a.path.exec(pathname) : null;
    if (match) return typeof a.answer === "function" ? a.answer(match) : a.answer;
  }
  return problem(404, "NOT_FOUND");
}
