import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { ErrorState, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { bounded } from "../useReviewStep.ts";
import { ReimportCompare, SHOWN } from "./ReimportCompare.tsx";
import {
  loadBooksTransaction,
  loadTableComparison,
  planNewMerge,
  sheetRowsOf,
  type BooksTransaction,
  type TableComparison,
} from "./reimportApi.ts";
import {
  countOf,
  defaultChoices,
  rowsWithBooks,
  shownRows,
  statusOf,
  type Choice,
  type Pill,
  type ShownRow,
} from "./reimportModel.ts";
import { useComparedAccounts } from "./useComparedAccounts.ts";
import { holdPicks, picksOf } from "./sheetDecisions.ts";

const CHUNK = 10;

type Loaded =
  | { kind: "loading" }
  | { kind: "error" }
  /** No earlier import of this table (or a statement): «Перевірка» has no comparison. */
  | { kind: "none" }
  | {
      kind: "ready";
      shown: readonly ShownRow[];
      books: ReadonlyMap<string, BooksTransaction>;
      merged: number;
      accountIds: readonly string[];
    };

/** The new rows of each account against the bank's: `auto` pairs are «зіллємо з випискою» (read only). */
async function mergedOf(api: ReturnType<typeof useAuthApi>, c: TableComparison): Promise<number> {
  const rows = sheetRowsOf(c);
  const byRow = new Map(rows.map((r) => [r.row, r]));
  const fresh = new Map<string, typeof rows>();
  for (const r of c.rows)
    if (r.kind === "new") fresh.set(r.accountId, [...(fresh.get(r.accountId) ?? []), byRow.get(r.row)!]);
  let merged = 0;
  for (const [accountId, part] of fresh) {
    const o = await bounded(planNewMerge(api, accountId, part));
    // A plan of the merge that failed leaves «зіллємо з випискою» at 0: the apply checks again.
    if (o.ok) merged += o.data.auto.length;
  }
  return merged;
}

/**
 * IMP-04@main-flows FR 3, FR 4; IMP-18@main-flows FR 1, AC1 (scenario 5, #1761 part 2): on «Перевірка», a table imported
 * before is shown against its last import — «Без змін» (skipped), «Нові» (added), «Змінені» (with «Взяти»), «Зниклі з
 * таблиці» (with «Лишити» / «Прибрати») and their counts. The choices are kept for the batch's «Застосувати», which sends
 * them before the apply (`sendSheetDecisions`); nothing is written here. A table never imported before shows nothing.
 */
export function ReimportReview({ batchId, fileId }: { batchId: string; fileId: string }) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [state, setState] = useState<Loaded>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState<ReadonlyMap<string, Choice>>(() => picksOf(batchId, fileId));

  useEffect(() => {
    let live = true;
    void (async () => {
      const c = await bounded(loadTableComparison(api, batchId, fileId));
      if (!live) return;
      if (!c.ok) {
        setState({ kind: "error" });
        return;
      }
      if (!c.data.reimport) {
        setState({ kind: "none" });
        return;
      }
      const shown = shownRows(c.data, sheetRowsOf(c.data));
      const merged = await mergedOf(api, c.data);
      const wanted = rowsWithBooks(shown, SHOWN).flatMap((r) => (r.transactionId ? [r.transactionId] : []));
      const books = new Map<string, BooksTransaction>();
      for (let i = 0; i < wanted.length; i += CHUNK) {
        const got = await Promise.all(
          wanted.slice(i, i + CHUNK).map((id) => bounded(loadBooksTransaction(api, id))),
        );
        got.forEach((g, k) => g.ok && books.set(wanted[i + k]!, g.data));
      }
      if (!live) return;
      const accountIds = [...c.data.rows, ...c.data.missing].map((r) => r.accountId);
      setState({ kind: "ready", shown, books, merged, accountIds });
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, round]);

  const choices = useMemo(() => {
    const base = new Map(defaultChoices(state.kind === "ready" ? state.shown : []));
    for (const [id, c] of picked) if (base.has(id)) base.set(id, c);
    return base;
  }, [state, picked]);

  const compared = useComparedAccounts(state.kind === "ready" ? state.accountIds : []);

  if (state.kind === "none") return null;
  if (state.kind === "loading")
    return (
      <div aria-busy="true" aria-label={t("reimport.loading")}>
        <Skeleton variant="row" lines={3} />
      </div>
    );
  if (state.kind === "error")
    return (
      <ErrorState
        text={t("reimport.error.load")}
        onRetry={() => {
          setState({ kind: "loading" });
          setRound((n) => n + 1);
        }}
      />
    );

  const counts: Record<Pill, number> = {
    all: state.shown.length,
    changed: countOf(state.shown, "changed"),
    new: countOf(state.shown, "new"),
    missing: countOf(state.shown, "missing"),
    unchanged: countOf(state.shown, "unchanged"),
  };
  return (
    <ReimportCompare
      shown={state.shown}
      counts={counts}
      books={state.books}
      choices={choices}
      status={statusOf(state.shown, choices, state.merged)}
      accounts={compared}
      onChoose={(id, c) =>
        setPicked((m) => {
          const next = new Map(m).set(id, c);
          holdPicks(batchId, fileId, next);
          return next;
        })
      }
    />
  );
}
