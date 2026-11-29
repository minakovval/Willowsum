import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { loadActiveAccounts } from "../import/api.ts";
import { loadTemplates, type Failed, type Template } from "./templatesApi.ts";

export type TemplatesState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly failed: Failed }
  | {
      readonly kind: "ready";
      readonly items: readonly Template[];
      readonly accounts: ReadonlyMap<string, string>;
    };

/** The request's outcome, or «no connection» when it throws (a screen never waits on a rejected promise). */
export const settled = <T>(request: Promise<Outcome<T>>): Promise<Outcome<T>> =>
  request.catch((): Outcome<T> => ({ ok: false, kind: "network" }));

/**
 * The templates of the space and the names of its accounts (for the scope «рахунок <назва>»). A name that cannot be read
 * leaves the scope as «Рахунок»: the list itself is what matters, so only its failure is an error.
 */
export function useTemplates(): { state: TemplatesState; retry: () => void } {
  const api = useAuthApi();
  const [state, setState] = useState<TemplatesState>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [list, accounts] = await Promise.all([
        settled(loadTemplates(api)),
        settled(loadActiveAccounts(api)),
      ]);
      if (!live) return;
      if (!list.ok) {
        setState({ kind: "error", failed: list });
        return;
      }
      setState({
        kind: "ready",
        items: list.data,
        accounts: new Map(accounts.ok ? accounts.data.map((a) => [a.id, a.name] as const) : []),
      });
    })();
    return () => {
      live = false;
    };
  }, [api, round]);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    setRound((n) => n + 1);
  }, []);
  return { state, retry };
}
