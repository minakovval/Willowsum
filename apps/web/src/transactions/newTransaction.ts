import { Decimal } from "@willowsum/domain-kernel";
import { useEffect, useState } from "react";
import { type paths } from "@willowsum/api-contract";
import { outcome, type Outcome } from "../auth/api.ts";
import type { ApiClient } from "@willowsum/api-contract";
import type { TransactionItem } from "./list.ts";

/** FIN-03@PoC d): the data of «Нова транзакція» (S-048) — the space's accounts, merchants and categories, and saving. */
export type Account =
  paths["/v1/accounts"]["get"]["responses"]["200"]["content"]["application/json"]["items"][number];
export type Merchant =
  paths["/v1/merchants"]["get"]["responses"]["200"]["content"]["application/json"]["items"][number];
export type CategoryGroup =
  paths["/v1/categories"]["get"]["responses"]["200"]["content"]["application/json"]["groups"][number];
export type Transaction =
  paths["/v1/transactions"]["post"]["responses"]["201"]["content"]["application/json"];
export type TxType = "expense" | "income";
/** The type switch of the form: «Переказ між рахунками» is a third mode (FR 28), not a sign of one amount. */
export type FormType = TxType | "transfer";
export type TxStatus = "posted" | "pending";

/** What a list of the form shows: a list that failed to load leaves its field empty, the form still works. */
export type Choices<T> = { readonly kind: "loading" } | { readonly kind: "ready"; readonly items: T };

const MAX_PAGES = 20;

async function loadAccounts(api: ApiClient): Promise<Account[] | null> {
  const rows: Account[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const o = await outcome(
      api.GET("/v1/accounts", { params: { query: { limit: 100, ...(cursor ? { cursor } : {}) } } }),
    );
    if (!o.ok) return null;
    rows.push(...o.data.items);
    cursor = o.data.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return rows.filter((a) => a.status === "active");
}

/**
 * The lists of the form, loaded once when it opens; `reload` after «Новий рахунок» or «Нова категорія». `null` items —
 * the list failed: the field says so (`accounts`) or stays empty (merchants, categories).
 */
export function useFormChoices(api: ApiClient): {
  accounts: Choices<Account[] | null>;
  merchants: Merchant[];
  groups: CategoryGroup[];
  reloadAccounts: () => Promise<Account[] | null>;
  reloadCategories: () => Promise<CategoryGroup[]>;
} {
  const [accounts, setAccounts] = useState<Choices<Account[] | null>>({ kind: "loading" });
  const [merchants, setMerchants] = useState<Merchant[]>([]);
  const [groups, setGroups] = useState<CategoryGroup[]>([]);

  const reloadAccounts = async () => {
    const rows = await loadAccounts(api);
    setAccounts({ kind: "ready", items: rows });
    return rows;
  };
  const reloadCategories = async () => {
    const o = await outcome(api.GET("/v1/categories"));
    const next = o.ok ? o.data.groups : [];
    setGroups(next);
    return next;
  };

  useEffect(() => {
    let live = true;
    void loadAccounts(api).then((rows) => {
      if (live) setAccounts({ kind: "ready", items: rows });
    });
    void outcome(api.GET("/v1/merchants")).then((o) => {
      if (live && o.ok) setMerchants(o.data.items.filter((m) => m.mergedInto === null));
    });
    void outcome(api.GET("/v1/categories")).then((o) => {
      if (live && o.ok) setGroups(o.data.groups);
    });
    return () => {
      live = false;
    };
  }, [api]);

  return { accounts, merchants, groups, reloadAccounts, reloadCategories };
}

/** FR 2: the amount is stored with its sign — «Списання» minus, «Надходження» plus; the field holds the size only. */
export function signed(amount: string, type: TxType): string {
  const size = amount.trim().replace(/^[+-]/, "");
  return type === "expense" ? `-${size}` : size;
}

/**
 * The amount in a currency with `places` digits after the point: trailing zeros go («45.00» → «45» for JPY); `null`
 * when it has more significant digits than the currency allows (45.50 for JPY) — the field is then empty again.
 */
export function fitAmount(amount: string, places: number): string | null {
  const [whole = "", fraction = ""] = amount.split(".");
  const digits = fraction.replace(/0+$/, "");
  if (digits.length > places) return null;
  return digits ? `${whole}.${digits}` : whole;
}

/** An amount that moves no money («0», «0,00»): the server refuses it (issue `zero`). */
export const isZero = (amount: string): boolean => /^[+-]?0*(\.0*)?$/.test(amount.trim());

/** «Теги»: the names separated by commas, trimmed, without empty or repeated ones (case-insensitive). */
export function tagNames(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.split(",")) {
    const name = raw.trim();
    const key = name.toLocaleLowerCase();
    if (name && !seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

export interface NewTransaction {
  accountId: string;
  currency: string;
  type: TxType;
  amount: string;
  date: string;
  counterparty: string;
  categoryId: string;
  description: string;
  tags: string[];
  status: TxStatus;
}

/** Why saving failed: a field the server refused, a closed account, or anything else with its support code. */
export type SaveFailure =
  | { readonly kind: "currency" }
  | { readonly kind: "future" }
  | { readonly kind: "closed" }
  /** A transfer in two currencies when the date has no official rate (`date: rate_unavailable`). */
  | { readonly kind: "rate" }
  | { readonly kind: "other"; readonly supportId?: string | undefined };

export type SaveResult =
  | { readonly kind: "saved"; readonly transaction: Transaction }
  /** The transaction is saved, its category or tags are not (they are separate requests). */
  | { readonly kind: "partial"; readonly transaction: Transaction }
  | { readonly kind: "failed"; readonly failure: SaveFailure };

function failureOf(o: Outcome<unknown>): SaveFailure {
  if (o.ok || o.kind === "network") return { kind: "other" };
  const issues = o.problem.errors ?? [];
  if (issues.some((i) => i.issue === "currency_mismatch")) return { kind: "currency" };
  if (issues.some((i) => i.issue === "date_in_future")) return { kind: "future" };
  if (issues.some((i) => i.issue === "rate_unavailable")) return { kind: "rate" };
  if (o.problem.code === "ACCOUNT_CLOSED") return { kind: "closed" };
  return { kind: "other", supportId: o.supportId };
}

/**
 * «Додати транзакцію»: one request creates the transaction (one journal event, FR 2, FR 3; the key makes a repeated
 * press create it once); the category (BUD-01, «вручну») and the tags (BUD-13) are set after it by their own requests,
 * as the API has no such fields on create.
 */
export async function saveTransaction(api: ApiClient, tx: NewTransaction, key: string): Promise<SaveResult> {
  const created = await outcome(
    api.POST("/v1/transactions", {
      params: { header: { "Idempotency-Key": key } },
      body: {
        accountId: tx.accountId,
        amount: { amount: signed(tx.amount, tx.type), currency: tx.currency },
        date: tx.date,
        counterparty: tx.counterparty.trim() || null,
        description: tx.description.trim() || null,
        status: tx.status,
      },
    }),
  );
  if (!created.ok) return { kind: "failed", failure: failureOf(created) };
  const transaction = created.data;
  const path = { transactionId: transaction.id };
  const follow: Promise<Outcome<unknown>>[] = [];
  if (tx.categoryId)
    follow.push(
      outcome(
        api.PUT("/v1/transactions/{transactionId}/category", {
          params: { path },
          body: { categoryId: tx.categoryId },
        }),
      ),
    );
  if (tx.tags.length)
    follow.push(
      outcome(
        api.PATCH("/v1/transactions/{transactionId}/attributes", {
          params: { path },
          body: { tags: tx.tags },
        }),
      ),
    );
  const done = await Promise.all(follow);
  return { kind: done.every((o) => o.ok) ? "saved" : "partial", transaction };
}

/**
 * BUD-11@PoC FR 3 «Схожа витрата вже є»: whether the space already has a transaction of the date with the same amount
 * and category — asked before the save, which goes on either way. Without a category there is nothing to compare; any
 * failure (no access, the switch off, the network) is «no hint», never a reason not to save.
 */
export async function similarExists(api: ApiClient, tx: NewTransaction): Promise<boolean> {
  if (!tx.categoryId) return false;
  // `outcome` turns a network failure into a result, so nothing here throws.
  const o = await outcome(
    api.GET("/v1/transactions/similar", {
      params: {
        query: {
          date: tx.date,
          amount: signed(tx.amount, tx.type),
          currency: tx.currency,
          categoryId: tx.categoryId,
        },
      },
    }),
  );
  return o.ok && o.data.similar;
}

/** The expense the hint speaks of: the first of the matches, and how many others there are. */
export interface SimilarExpense {
  readonly item: TransactionItem;
  readonly more: number;
}

/**
 * BUD-11@PoC FR 3, guide 9.5: which expense is «схожа» — read from the list with its own filters, before the save (so
 * the new one is not its own match), and narrowed to what the check counts: the same date, signed amount, currency and
 * category, not hidden, merged, split or a side of a transfer. `null` — not found or not read: the hint has no detail.
 */
export async function similarExpense(api: ApiClient, tx: NewTransaction): Promise<SimilarExpense | null> {
  if (!tx.categoryId) return null;
  const o = await outcome(
    api.GET("/v1/transactions", {
      params: {
        query: {
          page: "1",
          pageSize: "100",
          filter: [
            `date.gte:${tx.date}`,
            `date.lte:${tx.date}`,
            "type.eq:out",
            `category.eq:${tx.categoryId}`,
            `amount.gte:${tx.amount}`,
            `amount.lte:${tx.amount}`,
          ],
        },
      },
    }),
  );
  if (!o.ok) return null;
  const amount = new Decimal(signed(tx.amount, tx.type));
  const matches = o.data.items.filter(
    (i) =>
      i.date === tx.date &&
      i.amount.currency === tx.currency &&
      amount.equals(i.amount.amount) &&
      i.categoryId === tx.categoryId &&
      !i.hidden &&
      !i.mergedInto &&
      !i.split &&
      !i.transfer,
  );
  return matches[0] ? { item: matches[0], more: matches.length - 1 } : null;
}

export type AccountKind = Account["kind"];
export const ACCOUNT_KINDS: readonly AccountKind[] = [
  "current",
  "savings",
  "deposit",
  "cash",
  "credit-card",
  "loan",
];

/** «Новий рахунок» over the form (FR 32): the short form — type, name, currency and balance on today's date. */
export async function createAccount(
  api: ApiClient,
  input: { kind: AccountKind; name: string; currency: string; balance: string; today: string },
  key: string,
): Promise<Outcome<Account>> {
  const o = await outcome(
    api.POST("/v1/accounts", {
      params: { header: { "Idempotency-Key": key } },
      body: {
        kind: input.kind,
        name: input.name.trim(),
        balance: { amount: input.balance, currency: input.currency },
        balanceDate: input.today,
      },
    }),
  );
  return o as Outcome<Account>;
}

/** «Нова категорія» (FR 31): a custom category in a group of the transaction's kind. */
export async function createCategory(
  api: ApiClient,
  input: { groupId: string; name: string },
): Promise<Outcome<{ id: string }>> {
  return (await outcome(
    api.POST("/v1/categories", { body: { groupId: input.groupId, name: input.name.trim() } }),
  )) as Outcome<{ id: string }>;
}

export type TransferQuote =
  paths["/v1/transactions/transfer-rate"]["get"]["responses"]["200"]["content"]["application/json"];

/** The answer of the quote request as the form shows it: the rate, or a reason in words (never the raw response). */
export type QuoteState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly quote: TransferQuote }
  | { readonly kind: "forbidden" }
  | { readonly kind: "invalid" }
  | { readonly kind: "failed"; readonly supportId?: string | undefined };

/** FIN-03@PoC FR 37: the rate of the date (and, with both amounts, the deviation from it) — `transferQuote`. */
export async function fetchTransferQuote(
  api: ApiClient,
  query: { from: string; to: string; date: string; sent?: string; received?: string },
): Promise<QuoteState> {
  const o = await outcome(api.GET("/v1/transactions/transfer-rate", { params: { query } }));
  if (o.ok) return { kind: "ready", quote: o.data };
  if (o.kind === "network") return { kind: "failed" };
  if (o.problem.code === "FORBIDDEN") return { kind: "forbidden" };
  if (o.problem.code === "VALIDATION_FAILED") return { kind: "invalid" };
  return { kind: "failed", supportId: o.supportId };
}

const pow10 = (n: number): bigint => 10n ** BigInt(n);

/** «123.45» → 12345n in a currency of `places` digits; `null` for anything that is not a plain decimal that fits. */
export function toMinor(amount: string, places: number): bigint | null {
  const m = /^(\d+)(?:\.(\d*))?$/.exec(amount.trim());
  if (!m) return null;
  const fraction = (m[2] ?? "").replace(/0+$/, "");
  if (fraction.length > places) return null;
  return BigInt(m[1] ?? "0") * pow10(places) + BigInt(fraction.padEnd(places, "0") || "0");
}

export function fromMinor(minor: bigint, places: number): string {
  const digits = minor.toString().padStart(places + 1, "0");
  return places === 0 ? digits : `${digits.slice(0, -places)}.${digits.slice(-places)}`;
}

/**
 * The prefilled credit: `sent` (in the debit's currency) at `rate` (1 debit currency = `rate` credit currency),
 * rounded half to even to the digits of the credit's currency, as the server counts it. Whole numbers (minor
 * units, BigInt), no floats; `null` when an input is not a plain decimal.
 */
export function receivedAtRate(
  sent: string,
  rate: string,
  fromPlaces: number,
  toPlaces: number,
): string | null {
  const minor = toMinor(sent, fromPlaces);
  const r = /^(\d+)(?:\.(\d+))?$/.exec(rate.trim());
  if (minor === null || !r) return null;
  const scale = (r[2] ?? "").length;
  const rateInt = BigInt(`${r[1]}${r[2] ?? ""}`);
  const numerator = minor * rateInt * pow10(toPlaces);
  const denominator = pow10(fromPlaces + scale);
  let q = numerator / denominator;
  const twice = (numerator % denominator) * 2n;
  if (twice > denominator || (twice === denominator && q % 2n === 1n)) q += 1n;
  return fromMinor(q, toPlaces);
}

export interface NewTransfer {
  fromAccountId: string;
  fromCurrency: string;
  toAccountId: string;
  toCurrency: string;
  amount: string;
  /** The credit when the two currencies differ; `null` in one currency (the same amount). */
  received: string | null;
  date: string;
  counterparty: string;
  description: string;
}

/** «Додати транзакцію» for «Переказ між рахунками»: `createTransfer`, both sides «Проведена» at once (FR 36). */
export async function saveTransfer(
  api: ApiClient,
  tx: NewTransfer,
  key: string,
): Promise<
  | { readonly kind: "saved"; readonly transaction: Transaction }
  | { readonly kind: "failed"; readonly failure: SaveFailure }
> {
  const o = await outcome(
    api.POST("/v1/transactions/transfers", {
      params: { header: { "Idempotency-Key": key } },
      body: {
        fromAccountId: tx.fromAccountId,
        toAccountId: tx.toAccountId,
        amount: { amount: tx.amount, currency: tx.fromCurrency },
        ...(tx.received === null ? {} : { received: { amount: tx.received, currency: tx.toCurrency } }),
        date: tx.date,
        counterparty: tx.counterparty.trim() || null,
        description: tx.description.trim() || null,
      },
    }),
  );
  if (!o.ok) return { kind: "failed", failure: failureOf(o) };
  return { kind: "saved", transaction: o.data.outflow as unknown as Transaction };
}
