import { useCallback, useEffect, useState } from "react";
import type { ApiClient, paths } from "@willowsum/api-contract";
import { outcome, useAuthApi, type Outcome } from "../auth/api.ts";
import type { MessageKey } from "@willowsum/i18n";
import { categoryIndex } from "../categories/look.ts";
import { accountNames, failed, type Loaded } from "./list.ts";
import { changeFailure, type Transaction } from "./api.ts";

/**
 * IMP-03@PoC c) (wave 2, row 139): what S-059 «Пари» and «Позначити як переказ» read and send, on the merged server part
 * (#749): `GET /v1/transfer-proposals`, `POST …/transfer` («Підтвердити», «Поєднати в пару»), `POST …/not-transfer` («Не
 * пара») and `GET …/transfer-candidates`. The screen only shows what the server gives: no sums or rates are worked out here.
 */
export type Proposals =
  paths["/v1/transfer-proposals"]["get"]["responses"]["200"]["content"]["application/json"];
export type Proposal = Proposals["items"][number];
export type ConfirmedPairs =
  paths["/v1/transfer-pairs"]["get"]["responses"]["200"]["content"]["application/json"];
export type ConfirmedPair = ConfirmedPairs["items"][number];
export type Counterparts =
  paths["/v1/transactions/{transactionId}/transfer-candidates"]["get"]["responses"]["200"]["content"]["application/json"];
export type Counterpart = Counterparts["items"][number];

export type PairTotals = paths["/v1/pair-totals"]["get"]["responses"]["200"]["content"]["application/json"];
export type TotalPart = paths["/v1/pair-totals"]["get"]["parameters"]["query"]["part"];

/**
 * «Загальна сума» (IMP-03 FR 34) of a part, worked out by the server over all its elements. Read again whenever `list` —
 * the state of the part's own list — is new (an action, «Шукати пари знову»); the sum shown stays while it is read.
 */
export function usePairTotal(
  part: TotalPart,
  list: Loaded<unknown>,
): { state: Loaded<PairTotals>; reload: () => void } {
  const api = useAuthApi();
  const [read, setRead] = useState<{ part: TotalPart; state: Loaded<PairTotals> } | null>(null);
  const [version, setVersion] = useState(0);
  const listed = list.kind === "loading" ? null : list;
  useEffect(() => {
    if (listed === null) return;
    let live = true;
    void (async () => {
      const o = await outcome(api.GET("/v1/pair-totals", { params: { query: { part } } }));
      if (live) setRead({ part, state: o.ok ? { kind: "ready", data: o.data } : failed(o) });
    })();
    return () => {
      live = false;
    };
  }, [api, part, listed, version]);
  const reload = useCallback(() => {
    setRead(null);
    setVersion((v) => v + 1);
  }, []);
  return { state: read?.part === part ? read.state : { kind: "loading" }, reload };
}

export interface PairsData {
  readonly proposals: Proposals;
  /** Account label («Поточний ··4417») by id; a failed read leaves the id without a name. */
  readonly names: ReadonlyMap<string, string>;
  /** Category name by id; a failed read leaves the sides without one. */
  readonly categories: ReadonlyMap<string, string>;
}

async function categoryNames(api: ApiClient): Promise<ReadonlyMap<string, string>> {
  const tree = await outcome(api.GET("/v1/categories"));
  if (!tree.ok) return new Map();
  return new Map([...categoryIndex(tree.data.groups)].map(([id, c]) => [id, c.name]));
}

/** The open proposals with the account names, read again by `reload` (after an action, «Шукати пари знову»). */
export function usePairs(): { state: Loaded<PairsData>; reload: () => void; reloading: boolean } {
  const api = useAuthApi();
  const [state, setState] = useState<Loaded<PairsData>>({ kind: "loading" });
  const [version, setVersion] = useState(0);
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [o, names, categories] = await Promise.all([
        outcome(api.GET("/v1/transfer-proposals")),
        accountNames(api),
        categoryNames(api),
      ]);
      if (!live) return;
      setReloading(false);
      setState(o.ok ? { kind: "ready", data: { proposals: o.data, names, categories } } : failed(o));
    })();
    return () => {
      live = false;
    };
  }, [api, version]);
  const reload = useCallback(() => {
    setReloading(true);
    setVersion((v) => v + 1);
  }, []);
  return { state, reload, reloading };
}

/**
 * «Підтвердити» a proposal by `pairKind` (IMP-03 FR 8, FR 10, FR 11): a transfer or an exchange marks the outflow with
 * the inflow as its counterpart; a refund (`outflow` the purchase, `inflow` its refund) and a hold (`outflow` the hold,
 * `inflow` its charge) have their own endpoints.
 */
export function confirmPair(api: ApiClient, p: Proposal): Promise<Outcome<unknown>> {
  const out = p.outflow.transactionId;
  const inn = p.inflow.transactionId;
  if (p.pairKind === "refund")
    return outcome(api.POST("/v1/refund-pairs", { body: { purchaseId: out, refundId: inn } }));
  if (p.pairKind === "hold")
    return outcome(api.POST("/v1/hold-pairs", { body: { holdId: out, chargeId: inn } }));
  return markPair(api, out, inn);
}

/** A purchase a refund proposal offers when several fit one refund (IMP-03 FR 31). */
export type Purchase = NonNullable<Proposal["purchases"]>[number];

/** «Не пара» of a refund with a list of purchases (IMP-03 FR 31): the refund with each of them, one after another. */
export async function dismissPurchases(api: ApiClient, p: Proposal): Promise<Outcome<unknown>> {
  let last: Outcome<unknown> = await dismissProposal(api, p);
  for (const purchase of p.purchases ?? []) {
    if (!last.ok) break;
    if (purchase.transactionId !== p.outflow.transactionId)
      last = await dismissProposal(api, { ...p, outflow: purchase });
  }
  return last;
}

/** «Не пара» by `pairKind`: never proposed again (IMP-03 FR 12). */
export function dismissProposal(api: ApiClient, p: Proposal): Promise<Outcome<unknown>> {
  const out = p.outflow.transactionId;
  const inn = p.inflow.transactionId;
  if (p.pairKind === "refund")
    return outcome(api.POST("/v1/refund-pairs/dismiss", { body: { purchaseId: out, refundId: inn } }));
  if (p.pairKind === "hold")
    return outcome(api.POST("/v1/hold-pairs/dismiss", { body: { holdId: out, chargeId: inn } }));
  return dismissPair(api, out, inn);
}

/** «Роз'єднати» by `pairKind`: for a refund and a hold the item `id` is the refund's or the hold's. */
export function unpair(api: ApiClient, p: ConfirmedPair): Promise<Outcome<unknown>> {
  if (p.pairKind === "refund")
    return outcome(api.DELETE("/v1/refund-pairs/{refundId}", { params: { path: { refundId: p.id } } }));
  if (p.pairKind === "hold")
    return outcome(api.DELETE("/v1/hold-pairs/{holdId}", { params: { path: { holdId: p.id } } }));
  // A transfer's `id` is the pair's own: the mark is removed through one of its operations (FIN-03 FR 9).
  const transactionId = p.outflow.transactionId;
  return outcome(
    api.DELETE("/v1/transactions/{transactionId}/transfer", { params: { path: { transactionId } } }),
  );
}

/** «Підтвердити» a transfer and «Поєднати в пару»: the outflow marked with the inflow as its counterpart. */
export const markPair = (
  api: ApiClient,
  transactionId: string,
  counterpartId: string,
): Promise<Outcome<Transaction>> =>
  outcome(
    api.POST("/v1/transactions/{transactionId}/transfer", {
      params: { path: { transactionId } },
      body: { counterpartId },
    }),
  ) as Promise<Outcome<Transaction>>;

/** «Не пара» of a transfer: never proposed again (IMP-03 FR 12). */
export const dismissPair = (api: ApiClient, transactionId: string, counterpartId: string) =>
  outcome(
    api.POST("/v1/transactions/{transactionId}/not-transfer", {
      params: { path: { transactionId } },
      body: { counterpartId },
    }),
  );

export interface ConfirmedData {
  readonly pairs: ConfirmedPairs;
  readonly names: ReadonlyMap<string, string>;
  readonly categories: ReadonlyMap<string, string>;
}

/** «Підтверджені»: the confirmed pairs of every kind, read when the part opens and again by `reload`. */
export function useConfirmed(): {
  state: Loaded<ConfirmedData>;
  reload: () => void;
} {
  const api = useAuthApi();
  const [state, setState] = useState<Loaded<ConfirmedData>>({
    kind: "loading",
  });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [o, names, categories] = await Promise.all([
        outcome(api.GET("/v1/transfer-pairs")),
        accountNames(api),
        categoryNames(api),
      ]);
      if (!live) return;
      setState(o.ok ? { kind: "ready", data: { pairs: o.data, names, categories } } : failed(o));
    })();
    return () => {
      live = false;
    };
  }, [api, version]);
  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setVersion((v) => v + 1);
  }, []);
  return { state, reload };
}

/** The candidates of «Позначити як переказ» (FR 24), read when the dialog opens. */
export function useCounterparts(transactionId: string): {
  state: Loaded<{ counterparts: Counterparts; names: ReadonlyMap<string, string> }>;
  reload: () => void;
} {
  const api = useAuthApi();
  const [state, setState] = useState<
    Loaded<{ counterparts: Counterparts; names: ReadonlyMap<string, string> }>
  >({
    kind: "loading",
  });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [o, names] = await Promise.all([
        outcome(
          api.GET("/v1/transactions/{transactionId}/transfer-candidates", {
            params: { path: { transactionId } },
          }),
        ),
        accountNames(api),
      ]);
      if (!live) return;
      setState(o.ok ? { kind: "ready", data: { counterparts: o.data, names } } : failed(o));
    })();
    return () => {
      live = false;
    };
  }, [api, transactionId, version]);
  const reload = useCallback(() => {
    setState({ kind: "loading" });
    setVersion((v) => v + 1);
  }, []);
  return { state, reload };
}

export type OneSidedList =
  paths["/v1/one-sided-transfers"]["get"]["responses"]["200"]["content"]["application/json"];
export type OneSidedTransfer = OneSidedList["items"][number];

/**
 * «Односторонні» (IMP-03 FR 14, FR 18, FR 22): the one-sided transfers with the account names, read by `reload` after an
 * action and after «Шукати пари знову»; `count` of the list is the N of «Односторонні · N».
 */
export function useOneSided(): {
  state: Loaded<{ list: OneSidedList; names: ReadonlyMap<string, string> }>;
  reload: () => void;
} {
  const api = useAuthApi();
  const [state, setState] = useState<Loaded<{ list: OneSidedList; names: ReadonlyMap<string, string> }>>({
    kind: "loading",
  });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [o, names] = await Promise.all([outcome(api.GET("/v1/one-sided-transfers")), accountNames(api)]);
      if (!live) return;
      setState(o.ok ? { kind: "ready", data: { list: o.data, names } } : failed(o));
    })();
    return () => {
      live = false;
    };
  }, [api, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { state, reload };
}

/** «Це переказ» (`true`) and «Це не переказ» (`false`) of a one-sided transfer (FR 14, FR 22). */
export const setOneSided = (api: ApiClient, transactionId: string, isTransfer: boolean) =>
  outcome(
    api.PUT("/v1/transactions/{transactionId}/one-sided-transfer", {
      params: { path: { transactionId } },
      body: { isTransfer },
    }),
  );

/** «Шукати пари знову» (FR 23): the pairs are searched for again over every free operation; nothing is confirmed. */
export const searchPairs = (api: ApiClient) => outcome(api.POST("/v1/transfer-proposals/search"));

/** The refusals of a pair action the server names (409 account closed, changed by someone else, …), said plainly. */
const REFUSALS: Readonly<Record<string, MessageKey>> = {
  ACCOUNT_CLOSED: "tx.error.accountClosed",
  TRANSACTION_MERGED: "tx.error.merged",
  TRANSACTION_IN_TRANSFER: "pairs.error.inTransfer",
  VERSION_CONFLICT: "pairs.error.versionConflict",
  NOT_FOUND: "pairs.error.notFound",
  FORBIDDEN: "pairs.error.forbidden",
};

/**
 * The message of a failed pair action: the known refusal code first, else the generic «Помилка…», which names our side
 * only for an unknown answer of the server (guide 10.5); with the support code.
 */
export function pairFailure(o: Exclude<Outcome<unknown>, { ok: true }>): {
  key: MessageKey;
  code?: string | undefined;
} {
  const key = o.kind === "problem" ? REFUSALS[o.problem.code] : undefined;
  const unknown =
    o.kind === "problem" && o.problem.status >= 500 ? "pairs.action.error.server" : "pairs.action.error";
  return { key: key ?? unknown, code: changeFailure(o).code };
}
