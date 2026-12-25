import { useEffect, useState } from "react";
import type { operations } from "@willowsum/api-contract";
import type { MessageKey } from "@willowsum/i18n";
import { outcome, type Outcome, type useAuthApi } from "../auth/api.ts";
import { loadActiveAccounts, loadParse, type AccountItem, type Json } from "./api.ts";
import type { DecisionInput } from "./reviewApi.ts";
import { bounded } from "./useReviewStep.ts";

/**
 * IMP-05@main-flows FR 10–12: the calls and the pure part of filling empty amounts from another column. Amounts, counts
 * and examples all come from the server's answers; the screen does no money arithmetic.
 */
export type FillPreview = Json<operations["previewImportFillChoice"]>;
export type FillColumn = FillPreview["columns"][number];
export type AccountDecision = Extract<DecisionInput, { kind: "file-account" }>;

export interface FillChoice {
  readonly column: number;
  readonly currency: string;
}

/** Without a choice — only the columns that may be offered. */
export const loadFillPreview = (
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
  fileId: string,
  choice: FillChoice | null,
): Promise<Outcome<FillPreview>> =>
  bounded(
    outcome(
      api.POST("/v1/import/batches/{batchId}/files/{fileId}/review/fill-amount/preview", {
        params: { path: { batchId, fileId } },
        body: choice ? { column: choice.column, currency: choice.currency } : {},
      }),
    ),
  );

/** The stored choice of a file; null — none (or taken back). */
export function fillChoiceOf(decisions: readonly DecisionInput[], fileId: string): FillChoice | null {
  const d = decisions.flatMap((x) => (x.kind === "fill-amount" && x.fileId === fileId ? [x] : [])).at(-1);
  return d?.column && d.currency ? { column: d.column, currency: d.currency } : null;
}

export const fillDecision = (fileId: string, choice: FillChoice | null): DecisionInput => ({
  kind: "fill-amount",
  fileId,
  column: choice?.column ?? null,
  currency: choice?.currency ?? null,
});

/** An existing account the rows of the file are written to. */
export interface FillTarget {
  /** `own` — the file's only account; else the key of one of its several accounts. */
  readonly key: string;
  readonly account: AccountItem;
  readonly decision: AccountDecision | undefined;
}

export function fillTargets(
  fileId: string,
  boundId: string | null,
  decisions: readonly DecisionInput[],
  accounts: readonly AccountItem[],
): readonly FillTarget[] {
  const mine = decisions.flatMap((d) => (d.kind === "file-account" && d.fileId === fileId ? [d] : []));
  const chosen: { key: string; accountId: string; decision: AccountDecision | undefined }[] = mine.flatMap(
    (d) =>
      d.action === "existing" && d.accountId ? [{ key: d.account, accountId: d.accountId, decision: d }] : [],
  );
  // A file bound to an account with nothing decided about it goes to that account.
  if (mine.length === 0 && boundId) chosen.push({ key: "own", accountId: boundId, decision: undefined });
  return chosen.flatMap(({ key, accountId, decision }) => {
    const account = accounts.find((a) => a.id.toLowerCase() === accountId.toLowerCase());
    return account ? [{ key, account, decision }] : [];
  });
}

const has = (t: FillTarget, currency: string) => t.account.currencies.some((c) => c.currency === currency);

/** One currency only: it takes another one by the person's «+ додати ще валюту» and never by itself. */
export const needsAdding = (t: FillTarget, currency: string): boolean =>
  t.account.currencies.length < 2 && !has(t, currency) && !t.decision?.addCurrencies?.includes(currency);

/** Several currencies: the apply gives it the wallet by itself. */
export const addsItself = (t: FillTarget, currency: string): boolean =>
  t.account.currencies.length >= 2 && !has(t, currency);

/** The account's decision with one more currency; what was decided before stays. */
export const addCurrency = (fileId: string, t: FillTarget, currency: string): AccountDecision => ({
  ...(t.decision ?? {
    kind: "file-account",
    fileId,
    account: t.key,
    action: "existing",
    accountId: t.account.id,
  }),
  addCurrencies: [...new Set([...(t.decision?.addCurrencies ?? []), currency])].sort(),
});

/** The server's refusal of a choice, in plain words. */
export function refusalKey(o: Outcome<unknown>): MessageKey | null {
  if (o.ok) return null;
  if (o.kind === "network") return "importQ.fill.refused.network";
  if (o.kind !== "problem") return "importQ.fill.refused.failed";
  switch (o.problem.errors?.[0]?.issue ?? o.problem.code) {
    case "FIELD_CURRENCY_INVALID":
      return "importQ.fill.refused.currency";
    case "NOT_IN_CHECKS":
      return "importQ.fill.refused.column";
    case "ADD_CURRENCY_INVALID":
      return "importQ.fill.refused.currencyNotAdded";
    case "BATCH_STATE_CONFLICT":
      return "importQ.fill.refused.state";
    default:
      return "importQ.fill.refused.failed";
  }
}

export interface Loaded<T> {
  readonly data: T | null;
  /** Why the read failed, in plain words; null — no failure. */
  readonly failed: MessageKey | null;
  readonly retry: () => void;
}

/** One read with its retry; `key` names what is read, `again` reads it anew while the old data stays. */
export function useLoaded<T>(key: string, load: () => Promise<Outcome<T>>, again: unknown = null): Loaded<T> {
  const [read, setRead] = useState<{ key: string; out: Outcome<T> | null }>({ key, out: null });
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    void load().then((out) => {
      // A late answer of an earlier key is dropped.
      if (live) setRead({ key, out });
    });
    return () => {
      live = false;
    };
    // `load` is made anew on every render: only the key, the retry and `again` read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, round, again]);
  const out = read.key === key ? read.out : null;
  return {
    data: out?.ok ? out.data : null,
    failed: out ? refusalKey(out) : null,
    retry: () => {
      setRead({ key, out: null });
      setRound((n) => n + 1);
    },
  };
}

/** What the dialog needs to say whether an account lacks the chosen currency. */
export async function loadFillAccounts(
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
  fileId: string,
): Promise<Outcome<{ boundId: string | null; accounts: readonly AccountItem[] }>> {
  const [parse, accounts] = await Promise.all([
    bounded(loadParse(api, batchId)),
    bounded(loadActiveAccounts(api)),
  ]);
  if (!parse.ok) return parse;
  if (!accounts.ok) return accounts;
  const boundId = parse.data.files.find((f) => f.fileId === fileId)?.accountId ?? null;
  return { ok: true, data: { boundId, accounts: accounts.data } };
}
