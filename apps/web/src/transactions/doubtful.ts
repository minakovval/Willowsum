import { useCallback, useEffect, useState } from "react";
import type { ApiClient, paths } from "@willowsum/api-contract";
import { outcome, useAuthApi, type Outcome } from "../auth/api.ts";
import { accountNames, failed, type Loaded } from "./list.ts";

/**
 * FIN-03@main-flows FR 5 (G19): the doubtful pairs of «Можливий дубль» that «До розбору» shows beside the queue, on the
 * merged server part (G5): `GET /v1/duplicate-proposals`, `POST …/merge` («Об'єднати») and `POST …/not-duplicate` («Не
 * дубль»). The screen shows what the server gives; the server decides which pair is doubtful and what a merge keeps.
 */
export type DoubtfulProposals =
  paths["/v1/duplicate-proposals"]["get"]["responses"]["200"]["content"]["application/json"];
export type DoubtfulPair = DoubtfulProposals["items"][number];

export interface DoubtfulData {
  readonly pairs: DoubtfulProposals;
  readonly names: ReadonlyMap<string, string>;
}

/** The open doubtful pairs with the account names, read again by `reload` (after a decision). */
export function useDoubtful(): { state: Loaded<DoubtfulData>; reload: () => void } {
  const api = useAuthApi();
  const [state, setState] = useState<Loaded<DoubtfulData>>({ kind: "loading" });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true;
    void (async () => {
      const [o, names] = await Promise.all([outcome(api.GET("/v1/duplicate-proposals")), accountNames(api)]);
      if (!live) return;
      setState(o.ok ? { kind: "ready", data: { pairs: o.data, names } } : failed(o));
    })();
    return () => {
      live = false;
    };
  }, [api, version]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { state, reload };
}

/** «Об'єднати»: the second one merged into the first (FIN-03 FR 11); the server keeps the bank's of a manual and a bank's. */
export const mergePair = (api: ApiClient, p: DoubtfulPair): Promise<Outcome<unknown>> =>
  outcome(
    api.POST("/v1/transactions/{transactionId}/merge", {
      params: { path: { transactionId: p.first.transactionId } },
      body: { duplicateId: p.second.transactionId },
    }),
  );

/** «Не дубль»: the mark is taken off the pair for good (FIN-03 FR 12). */
export const dismissPair = (api: ApiClient, p: DoubtfulPair): Promise<Outcome<unknown>> =>
  outcome(
    api.POST("/v1/transactions/{transactionId}/not-duplicate", {
      params: { path: { transactionId: p.first.transactionId } },
      body: { counterpartId: p.second.transactionId },
    }),
  );
