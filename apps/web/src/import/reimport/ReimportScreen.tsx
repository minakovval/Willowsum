import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { ErrorState, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { bounded } from "../useReviewStep.ts";
import { ReimportCompare, SHOWN } from "./ReimportCompare.tsx";
import {
  applyDecisions,
  loadBooksTransaction,
  planComparison,
  planNewMerge,
  type BooksTransaction,
  type SheetRowInput,
} from "./reimportApi.ts";
import {
  countOf,
  decisionsOf,
  defaultChoices,
  rowsWithBooks,
  shownRows,
  statusOf,
  type Choice,
  type Pill,
  type ShownRow,
} from "./reimportModel.ts";
import { useComparedAccounts } from "./useComparedAccounts.ts";

/** The most decisions one apply takes (the server's ceiling); more is refused here, nothing is sent. */
export const DECISIONS_MAX = 500;
const CHUNK = 10;

type Loaded =
  | { kind: "loading" }
  | { kind: "error"; code?: string }
  | {
      kind: "ready";
      shown: readonly ShownRow[];
      books: ReadonlyMap<string, BooksTransaction>;
      merged: number;
    };

/**
 * IMP-04@main-flows FR 3, FR 4; IMP-18@main-flows AC1, AC2 (G19 part 2): the screen of the re-import of a table into one
 * account. It asks the server for the plan (nothing is written), reads the records «У Willowsum» of the rows it
 * draws, keeps the user's decisions and sends them once with «Застосувати». The rows of the new file come from the
 * caller (the import step); the new rows are written by the import's own apply, not here.
 */
export function ReimportScreen(props: {
  accountId: string;
  rows: readonly SheetRowInput[];
  onApplied?: (applied: number) => void;
}) {
  const { accountId, rows, onApplied } = props;
  const { t } = useI18n();
  const api = useAuthApi();
  const [state, setState] = useState<Loaded>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [busy, setBusy] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applied, setApplied] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      const plan = await bounded(planComparison(api, accountId, rows));
      if (!live) return;
      if (!plan.ok) {
        setState({ kind: "error" });
        return;
      }
      const shown = shownRows(plan.data, rows);
      const fresh = shown.filter((r) => r.group === "new" && r.sheet);
      const merge = fresh.length
        ? await bounded(
            planNewMerge(
              api,
              accountId,
              fresh.map((r) => r.sheet!),
            ),
          )
        : null;
      const wanted = rowsWithBooks(shown, SHOWN).flatMap((r) => (r.transactionId ? [r.transactionId] : []));
      const books = new Map<string, BooksTransaction>();
      for (let i = 0; i < wanted.length; i += CHUNK) {
        const got = await Promise.all(
          wanted.slice(i, i + CHUNK).map((id) => bounded(loadBooksTransaction(api, id))),
        );
        got.forEach((g, k) => g.ok && books.set(wanted[i + k]!, g.data));
      }
      if (!live) return;
      // A plan of the merge that failed leaves «зіллємо з випискою» at 0: the apply of the import checks again.
      setState({ kind: "ready", shown, books, merged: merge?.ok ? merge.data.auto.length : 0 });
      setPicked(new Map());
    })();
    return () => {
      live = false;
    };
  }, [api, accountId, rows, round]);

  const choices = useMemo(() => {
    const shown = state.kind === "ready" ? state.shown : [];
    const base = new Map(defaultChoices(shown));
    for (const [id, c] of picked) if (base.has(id)) base.set(id, c);
    return base;
  }, [state, picked]);

  const compared = useComparedAccounts([accountId]);
  const apply = useCallback(async () => {
    if (state.kind !== "ready" || busy) return;
    const decisions = decisionsOf(state.shown, choices);
    if (decisions.length > DECISIONS_MAX) {
      setApplyError(t("reimport.error.tooMany", { max: String(DECISIONS_MAX) }));
      return;
    }
    setBusy(true);
    setApplyError(null);
    const o = await bounded(applyDecisions(api, decisions));
    setBusy(false);
    if (!o.ok) {
      setApplyError(t("reimport.error.apply"));
      return;
    }
    setApplied(o.data.applied);
    onApplied?.(o.data.applied);
  }, [api, busy, choices, onApplied, state, t]);

  if (state.kind === "loading")
    return (
      <div aria-busy="true" aria-label={t("reimport.loading")}>
        <Skeleton variant="row" lines={5} />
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
    <>
      {applied !== null ? (
        <p role="status" data-testid="reimport-applied">
          {t("reimport.applied", { count: String(applied) })}
        </p>
      ) : null}
      <ReimportCompare
        shown={state.shown}
        counts={counts}
        books={state.books}
        choices={choices}
        status={statusOf(state.shown, choices, state.merged)}
        onChoose={(id, c) => setPicked((m) => new Map(m).set(id, c))}
        busy={busy}
        onApply={() => void apply()}
        applyError={applyError}
        written={applied !== null}
        accounts={compared}
      />
    </>
  );
}
