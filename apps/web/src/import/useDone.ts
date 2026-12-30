import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthApi } from "../auth/api.ts";
import {
  loadBatchProposals,
  loadCategoryGroups,
  loadCreatedAccounts,
  loadCreatedCategories,
  loadErrorRows,
  loadHistoryPending,
  loadImportPairs,
  loadImportTransactions,
  type ImportPairs,
  type ImportTransactions,
  loadSpaceAccounts,
  type CreatedAccounts,
  type CategoryGroups,
  type CreatedCategories,
  type DoubtfulProposals,
  type SpaceAccounts,
} from "./doneApi.ts";
import { madeAccounts, pairFigures, type ItemCounts, type ItemId, type MadeAccount } from "./doneModel.ts";
import { RULES_CHANGED } from "../rules/suggestions/acceptedNotice.ts";
import { loadResult, type FollowUp } from "./resultApi.ts";
import { useCategorizing } from "./useCategorizing.ts";

/** What one read of the step «Готово» got; a part that could not be read is `null` (its tile says so and offers a retry). */
export interface DoneData {
  readonly accounts: readonly MadeAccount[] | null;
  readonly categories: CreatedCategories | null;
  readonly categoryGroups: CategoryGroups | null;
  readonly proposals: DoubtfulProposals | null;
  /** The first page of the transactions this import wrote, and its waiting pairs. */
  readonly written: ImportTransactions | null;
  readonly pairs: ImportPairs | null;
  readonly space: SpaceAccounts | null;
  readonly followUp: FollowUp;
  /** BUD-21@main-flows FR 8: rules from the import's history left to accept; `null` — the import has none, `undefined` — unread. */
  readonly historyPending: number | null | undefined;
  /** IMP-14@main-flows AC1: rows of the batch in the error files; `null` — not found in the history, `undefined` — unread. */
  readonly errorRows: number | null | undefined;
}

export interface DoneState {
  readonly loading: boolean;
  readonly data: DoneData | null;
  readonly counts: ItemCounts;
  /** Items that had a count earlier on this visit: they stay in the list as «вирішено» (FR 14). */
  readonly seen: ReadonlySet<ItemId>;
  readonly reload: () => void;
  /** Transactions the automatic categorisation still works on; above 0 «Без категорії» is not an open item. */
  readonly categorizing: number;
  /** The categorisation ran while the person looked at the step: it does not leave by itself then. */
  readonly watched: boolean;
}

const ZERO: ItemCounts = { history: 0, pairs: 0, doubtful: 0, errors: 0, balances: 0, uncategorized: 0 };

export function countsOf(data: DoneData, categorizing = 0): ItemCounts {
  const pairs = pairFigures(data.followUp, data.proposals);
  return {
    history: data.historyPending ?? 0,
    pairs: pairs.toConfirm,
    doubtful: pairs.doubtful,
    errors: data.errorRows ?? 0,
    // The API has no «no opening balance» flag (the balance includes the imported rows): 0 until it exists, FR 14.
    balances: 0,
    // While the categories are being set the figure is not yet one for the person to act on.
    uncategorized: categorizing > 0 ? 0 : data.followUp.uncategorized,
  };
}

/**
 * IMP-08@main-flows FR 14, ПВ-25 (G17): the reads behind the tiles and the list of «Лишилось вирішити» for one applied
 * batch. They run again when the person comes back to the tab (the items are decided on other pages), so a decided item
 * turns «вирішено» without a reload. `followUp` is the result's own (the step reads it; the banner reads it itself).
 */
export function useDone(batchId: string, followUp: FollowUp | null): DoneState {
  const api = useAuthApi();
  const [data, setData] = useState<DoneData | null>(null);
  const [loading, setLoading] = useState(true);
  const [seen, setSeen] = useState<ReadonlySet<ItemId>>(new Set());
  const [round, setRound] = useState(0);
  const latest = useRef(0);
  const shown = useRef<FollowUp | null>(null);
  useEffect(() => {
    shown.current = data?.followUp ?? null;
  }, [data]);

  useEffect(() => {
    if (!followUp) return;
    const mine = ++latest.current;
    void (async () => {
      const [r, a, c, p, s, g, h, e, w, q] = await Promise.all([
        // The result is read again too: «Пари» and «Без категорії» change on other pages (round 0 has it from the step).
        round === 0 ? Promise.resolve(null) : loadResult(api, batchId).catch(() => null),
        loadCreatedAccounts(api, batchId).catch(() => null),
        loadCreatedCategories(api, batchId).catch(() => null),
        loadBatchProposals(api, batchId).catch(() => null),
        loadSpaceAccounts(api).catch(() => null),
        loadCategoryGroups(api).catch(() => null),
        loadHistoryPending(api, batchId).catch(() => undefined),
        loadErrorRows(api, batchId).catch(() => undefined),
        loadImportTransactions(api, batchId).catch(() => null),
        loadImportPairs(api, batchId).catch(() => null),
      ]);
      if (mine !== latest.current) return;
      const made =
        a?.ok && s?.ok
          ? madeAccounts(a.data.accounts as CreatedAccounts, s.data.items as SpaceAccounts)
          : null;
      const next: DoneData = {
        accounts: made,
        categories: c?.ok ? c.data.categories : null,
        categoryGroups: g?.ok ? g.data.groups : null,
        proposals: p?.ok ? p.data : null,
        written: w?.ok ? w.data : null,
        pairs: q?.ok ? q.data : null,
        space: s?.ok ? (s.data.items as SpaceAccounts) : null,
        // A read of the result that failed keeps what is on the screen.
        followUp: round === 0 ? followUp : ((r?.ok ? r.data.followUp : null) ?? shown.current ?? followUp),
        historyPending: h,
        errorRows: e,
      };
      const counts = countsOf(next, next.followUp.categorizing);
      setSeen((old) => {
        const grown = new Set(old);
        for (const id of Object.keys(counts) as ItemId[]) if (counts[id] > 0) grown.add(id);
        // AC13: an import that has learned rules keeps the item once they are accepted — «вирішено», not gone.
        if (next.historyPending !== null && next.historyPending !== undefined) grown.add("history");
        return grown.size === old.size ? old : grown;
      });
      setData(next);
      setLoading(false);
    })();
    return () => {
      latest.current = -1;
    };
  }, [api, batchId, followUp, round]);

  const reload = useCallback(() => setRound((n) => n + 1), []);
  useEffect(() => {
    const onFocus = () => reload();
    window.addEventListener("focus", onFocus);
    // FR 11: «Відмінити» of the acceptance brings the rules back to the list.
    window.addEventListener(RULES_CHANGED, onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(RULES_CHANGED, onFocus);
    };
  }, [reload]);

  const onRead = useCallback((read: FollowUp) => setData((d) => d && { ...d, followUp: read }), []);
  const categorizing = useCategorizing(
    api,
    batchId,
    followUp ? (data?.followUp.categorizing ?? 0) : 0,
    onRead,
    // Once the categories are set, the step is read whole again: the table of transactions gets them.
    reload,
  );
  const [watched, setWatched] = useState(false);
  if (categorizing > 0 && !watched) setWatched(true);
  // A wait that was given up on leaves «Без категорії» in the list with its number: it stays there once decided.
  const gaveUp = categorizing === 0 && (data?.followUp.categorizing ?? 0) > 0;
  if (gaveUp && (data?.followUp.uncategorized ?? 0) > 0 && !seen.has("uncategorized"))
    setSeen(new Set([...seen, "uncategorized"]));
  return {
    loading: loading && followUp !== null,
    data,
    counts: data ? countsOf(data, categorizing) : ZERO,
    seen,
    reload,
    categorizing,
    watched,
  };
}
