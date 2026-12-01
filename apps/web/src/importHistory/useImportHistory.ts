import { useCallback, useEffect, useState } from "react";
import { useAuthApi } from "../auth/api.ts";
import { settled } from "../importTemplates/useTemplates.ts";
import { loadTemplates, type Failed } from "../importTemplates/templatesApi.ts";
import { loadAccountNames, loadHistory, type HistoryRecord } from "./historyApi.ts";

export type HistoryState =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly failed: Failed }
  | {
      readonly kind: "ready";
      readonly items: readonly HistoryRecord[];
      readonly next: string | null;
      readonly accounts: ReadonlyMap<string, string>;
      readonly recipes: ReadonlyMap<string, string>;
      readonly moreFailed: boolean;
    };

/**
 * The records of the history and the names they show (accounts, templates). A name that cannot be read leaves a plain
 * word in its place: only the records' own failure is an error. «Показати ще» reads the next page.
 */
export function useImportHistory(): {
  state: HistoryState;
  retry: () => void;
  more: () => void;
  markRolledBack: (batchId: string) => void;
} {
  const api = useAuthApi();
  const [state, setState] = useState<HistoryState>({ kind: "loading" });
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    void (async () => {
      const page = await settled(loadHistory(api));
      if (!live) return;
      if (!page.ok) return setState({ kind: "error", failed: page });
      // The names are read only when a record needs them: an account, a template.
      const files = page.data.items.flatMap((r) => r.files);
      const [accounts, recipes] = await Promise.all([
        files.some((f) => f.accountId) ? settled(loadAccountNames(api)) : undefined,
        files.some((f) => f.recipe) ? settled(loadTemplates(api)) : undefined,
      ]);
      if (!live) return;
      setState({
        kind: "ready",
        items: page.data.items,
        next: page.data.nextCursor,
        accounts: accounts?.ok ? accounts.data : new Map(),
        recipes: new Map(recipes?.ok ? recipes.data.map((r) => [r.id, r.name] as const) : []),
        moreFailed: false,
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

  const more = useCallback(() => {
    if (state.kind !== "ready" || !state.next) return;
    const current = state;
    void settled(loadHistory(api, current.next!)).then((page) =>
      setState(
        page.ok
          ? {
              ...current,
              items: [...current.items, ...page.data.items],
              next: page.data.nextCursor,
              moreFailed: false,
            }
          : { ...current, moreFailed: true },
      ),
    );
  }, [api, state]);

  /** IMP-16@PoC FR 9: a rolled-back batch stays in the history as «Відкочено» and cannot be rolled back again. */
  const markRolledBack = useCallback((batchId: string) => {
    setState((s) =>
      s.kind === "ready"
        ? {
            ...s,
            items: s.items.map((r) =>
              r.batch.id === batchId
                ? { ...r, batch: { ...r.batch, state: "rolled-back", rollbackUntil: null } }
                : r,
            ),
          }
        : s,
    );
  }, []);

  return { state, retry, more, markRolledBack };
}
