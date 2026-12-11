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
  // Any other read: an empty list, so a page without its own answer shows its empty state (not null: no schema).
  { method: "GET", path: /^\/v1\//, contract: null, answer: ok({ items: [], data: [], total: 0, nextCursor: null }) },
];

/** The answer for a request; no match → 404. */
export function answerFor(method, pathname) {
  for (const a of ANSWERS) {
    const match = a.method === method ? a.path.exec(pathname) : null;
    if (match) return typeof a.answer === "function" ? a.answer(match) : a.answer;
  }
  return problem(404, "NOT_FOUND");
}
