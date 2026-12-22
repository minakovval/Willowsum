import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuthApi } from "../auth/api.ts";
import {
  loadBatch,
  loadParse,
  loadReadiness,
  type BatchDetail,
  type Failed,
  type FileParse,
  type Readiness,
} from "./api.ts";
import { clearRows, dateExample, questionsOf, type FileData, type Question } from "./questionsModel.ts";
import {
  decide,
  loadDecisions,
  loadDuplicates,
  loadFileRows,
  loadReview,
  loadReviewRows,
  type DecisionInput,
  type FileRow,
  type ReviewRow,
} from "./reviewApi.ts";
import { ownSkipped, reviewFiles, type ReviewFile } from "./reviewModel.ts";
import { POLLING } from "./useImportStep.ts";
import { bounded, failureOf, type Failure } from "./useReviewStep.ts";

export type QuestionsView =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly failure: Failure }
  | { readonly kind: "closed"; readonly state: BatchDetail["state"] }
  | {
      readonly kind: "ready";
      readonly files: readonly ReviewFile[];
      readonly readiness: Readiness;
      readonly data: ReadonlyMap<string, FileData>;
      /** IMP-04@main-flows FR 3: the accepted, read files that may be a table imported before; each is compared. */
      readonly compared: readonly string[];
      /** The files with no account of their own: see `errorRows`. */
      readonly unbound: Unbound;
    };

/** By file with no account of its own: the keys (`a0`…) of its accounts whose rows go to an existing account. */
type Unbound = ReadonlyMap<string, ReadonlySet<string>>;

/** The keys of the file's accounts decided «Це мій наявний», and of those added to such an account. */
function toExisting(decisions: readonly DecisionInput[], fileId: string): ReadonlySet<string> {
  const of = decisions.flatMap((x) => (x.kind === "file-account" && x.fileId === fileId ? [x] : []));
  const chosen = new Set(of.flatMap((x) => (x.action === "existing" ? [x.account] : [])));
  const added = of.filter((x) => x.action === "merge" && x.into !== undefined && chosen.has(x.into));
  return new Set([...chosen, ...added.map((x) => x.account)]);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** The pages of the file's rows read to find one row's values: the first error row is near the start in practice. */
const VALUE_PAGES = 30;

/** The values of one file row (date, text), read in order, or `null` when it is not among the first pages. */
async function valuesOf(
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
  fileId: string,
  row: number,
): Promise<FileRow | null> {
  let cursor: string | null = null;
  for (let page = 0; page < VALUE_PAGES; page++) {
    const o: Awaited<ReturnType<typeof loadFileRows>> = await bounded(
      loadFileRows(api, batchId, fileId, cursor),
    );
    if (!o.ok) return null;
    const hit = o.data.items.find((r) => r.row === row);
    if (hit) return hit;
    if (!o.data.nextCursor || (o.data.items.at(-1)?.row ?? 0) > row) return null;
    cursor = o.data.nextCursor;
  }
  return null;
}

/** The first row of the file whose date reads as the example does (the API names no row for the order question). */
async function rowWithDate(
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
  fileId: string,
  iso: string,
): Promise<number | null> {
  let cursor: string | null = null;
  for (let page = 0; page < VALUE_PAGES; page++) {
    const o: Awaited<ReturnType<typeof loadFileRows>> = await bounded(
      loadFileRows(api, batchId, fileId, cursor),
    );
    if (!o.ok) return null;
    const hit = o.data.items.find((r) => r.date === iso);
    if (hit) return hit.row;
    if (!o.data.nextCursor) return null;
    cursor = o.data.nextCursor;
  }
  return null;
}

/**
 * All rows of the file the review calls errors. `existing` — of a file with no account of its own, else undefined: its
 * review cannot take a row's currency from the «Рахунки» decision and calls such rows errors, but the apply writes them
 * in the currency of the account it creates. They are left out: nobody is asked about them and «Пропустити ці рядки»
 * never drops them. The apply refuses, and so the step asks about, the rows of an existing account (it gives them no
 * currency) and the rows whose fee does not read: the review names only the currency of these.
 */
async function errorRows(
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
  fileId: string,
  existing: ReadonlySet<string> | undefined,
): Promise<readonly ReviewRow[] | Failed> {
  const rows: ReviewRow[] = [];
  let cursor: string | null = null;
  do {
    const o: Awaited<ReturnType<typeof loadReviewRows>> = await bounded(
      loadReviewRows(api, batchId, fileId, "error", cursor),
    );
    if (!o.ok) return o;
    rows.push(...o.data.items);
    cursor = o.data.nextCursor;
  } while (cursor);
  if (!existing) return rows;
  const written = (x: ReviewRow) =>
    x.issue === "currency" &&
    x.flags.includes("currency-missing") &&
    !x.flags.some((f) => FEE_FLAGS.has(f)) &&
    !(x.account !== null && existing.has(x.account));
  return rows.filter((x) => !written(x));
}
const FEE_FLAGS: ReadonlySet<string> = new Set(["fee-unreadable", "fee-basis-unknown"]);
const isRows = (x: readonly ReviewRow[] | Failed): x is readonly ReviewRow[] => Array.isArray(x);

/**
 * IMP-08@main-flows FR 12 (G16): the state of the step «Перевірка» — the batch, its parse and readiness, and per file what
 * the questions are made of: the review, the duplicate preview, the first rows that ask something and the answers given
 * so far. One answer is one `POST …/decisions`; afterwards everything is read again (the page keeps showing the old data
 * meanwhile, so the cards do not jump).
 */
export function useQuestionsStep(batchId: string) {
  const api = useAuthApi();
  const [view, setView] = useState<QuestionsView>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const [decisionFailure, setDecisionFailure] = useState<Failure | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      for (;;) {
        const b = await bounded(loadBatch(api, batchId));
        if (!live) return;
        if (!b.ok) {
          setView(
            b.kind === "problem" && b.problem.code === "NOT_FOUND"
              ? { kind: "missing" }
              : { kind: "error", failure: failureOf(b) },
          );
          return;
        }
        if (["applied", "rolled-back", "cancelled"].includes(b.data.state)) {
          setView({ kind: "closed", state: b.data.state });
          return;
        }
        const p = await bounded(loadParse(api, batchId));
        if (!live) return;
        if (!p.ok) {
          setView({ kind: "error", failure: failureOf(p) });
          return;
        }
        if (p.data.progress.pending > 0) {
          await sleep(POLLING.ms);
          if (!live) return;
          continue;
        }
        const read = new Set(p.data.files.filter((f) => f.state === "parsed").map((f) => f.fileId));
        const compared = b.data.fileList
          .filter((f) => f.status === "accepted" && read.has(f.id))
          .map((f) => f.id);
        const [r, d] = await Promise.all([
          bounded(loadReadiness(api, batchId)),
          bounded(loadDecisions(api, batchId)),
        ]);
        if (!live) return;
        if (!r.ok || !d.ok) {
          setView({ kind: "error", failure: failureOf((!r.ok ? r : d) as Failed) });
          return;
        }
        const listed = reviewFiles(
          b.data,
          new Map(p.data.files.map((f) => [f.fileId, f as FileParse])),
          ownSkipped(d.data),
        );
        const own = new Set(
          d.data.flatMap((x) =>
            x.kind === "file-account" &&
            x.account === "own" &&
            (x.action === "existing" || x.action === "create")
              ? [x.fileId]
              : [],
          ),
        );
        const unbound: Unbound = new Map(
          p.data.files
            .filter((x) => x.accountId === null && !own.has(x.fileId))
            .map((x) => [x.fileId, toExisting(d.data, x.fileId)]),
        );
        const entries = await Promise.all(
          listed.map(async (f): Promise<readonly [string, FileData] | Failed> => {
            const [review, dups, clarifying, errors, signs] = await Promise.all([
              bounded(loadReview(api, batchId, f.fileId)),
              bounded(loadDuplicates(api, batchId, f.fileId)),
              bounded(loadReviewRows(api, batchId, f.fileId, "needs-clarification", null)),
              bounded(loadReviewRows(api, batchId, f.fileId, "error", null)),
              bounded(loadReviewRows(api, batchId, f.fileId, "sign-unconfirmed", null)),
            ]);
            if (!review.ok) return review;
            const dateRow = async (fileId: string, r: typeof review.data) => {
              const ex = dateExample(r);
              return ex ? rowWithDate(api, batchId, fileId, ex[ex.system]) : null;
            };
            if (!dups.ok) return dups;
            // Only an unbound file needs all its error rows: the count without those the apply writes.
            const existing = unbound.get(f.fileId);
            const all = existing ? await errorRows(api, batchId, f.fileId, existing) : null;
            if (all && !isRows(all)) return all;
            const errorItems = all ?? (errors.ok ? errors.data.items : null);
            const { counts } = review.data;
            const shown = all
              ? { ...review.data, counts: { ...counts, states: { ...counts.states, error: all.length } } }
              : review.data;
            // After the rows are skipped no error is left: the first skipped row stands for the answered question.
            const skipped =
              errorItems?.length === 0
                ? await bounded(loadReviewRows(api, batchId, f.fileId, "excluded", null))
                : null;
            const first = errorItems?.[0] ?? (skipped?.ok ? skipped.data.items[0] : undefined);
            const firstError = first
              ? { row: first.row, values: await valuesOf(api, batchId, f.fileId, first.row) }
              : null;
            return [
              f.fileId,
              {
                review: shown,
                duplicates: dups.data.items,
                clarifying: clarifying.ok ? clarifying.data.items : [],
                firstError,
                dateRow: await dateRow(f.fileId, review.data),
                firstSign: signs.ok ? (signs.data.items[0]?.row ?? null) : null,
                decisions: d.data,
              },
            ];
          }),
        );
        const failed = entries.find((e): e is Failed => !Array.isArray(e));
        if (!live) return;
        if (failed) {
          setView({ kind: "error", failure: failureOf(failed) });
          return;
        }
        setView({
          kind: "ready",
          files: listed,
          readiness: r.data,
          data: new Map(entries as [string, FileData][]),
          compared,
          unbound,
        });
        return;
      }
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, round]);

  const questions: readonly Question[] = useMemo(
    () => (view.kind === "ready" ? questionsOf(view.files, view.data, view.readiness) : []),
    [view],
  );
  const clear = useMemo(() => (view.kind === "ready" ? clearRows(view.files, view.data) : 0), [view]);

  /** Sends the answers (200 a request), then reads the batch again. */
  const answer = useCallback(
    async (decisions: readonly DecisionInput[]) => {
      setDeciding(true);
      setDecisionFailure(null);
      for (let i = 0; i < decisions.length; i += 200) {
        const o = await bounded(decide(api, batchId, decisions.slice(i, i + 200)));
        if (!o.ok) {
          setDecisionFailure(failureOf(o));
          setDeciding(false);
          return false;
        }
      }
      setRound((n) => n + 1);
      setDeciding(false);
      return true;
    },
    [api, batchId],
  );

  /** «Пропустити ці рядки»: one exclusion per row with an error the question counts, all pages. */
  const skipErrors = useCallback(
    async (fileId: string) => {
      const existing = view.kind === "ready" ? view.unbound.get(fileId) : undefined;
      const rows = await errorRows(api, batchId, fileId, existing);
      if (!isRows(rows)) {
        setDecisionFailure(failureOf(rows));
        return false;
      }
      return answer(rows.map((r) => ({ kind: "row", fileId, row: r.row, action: "exclude" })));
    },
    [api, batchId, answer, view],
  );

  const reload = useCallback(() => {
    setView({ kind: "loading" });
    setRound((n) => n + 1);
  }, []);

  return { view, questions, clear, answer, skipErrors, deciding, decisionFailure, reload };
}
