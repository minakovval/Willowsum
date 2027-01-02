import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import { useI18n } from "@willowsum/i18n";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { REREAD, takeSkippedAccount, type AccountSummary } from "./accountSkip.ts";
import type { CardFailure } from "./engine/ConfirmCard.tsx";
import { fieldKey } from "./engine/cardModel.ts";
import { useAnswerNotes } from "./engine/AnswerNotes.tsx";
import { loadReading, sendAnswer, type Answers, type Cleared } from "./engine/readingApi.ts";
import {
  loadBatch,
  loadParse,
  loadReadiness,
  type BatchDetail,
  type Failed,
  type FileParse,
  type Readiness,
} from "./api.ts";
import {
  clearRows,
  dateExample,
  heldRows,
  questionsOf,
  type FileData,
  type Question,
} from "./questionsModel.ts";
import {
  decide,
  loadDecisions,
  loadDuplicates,
  loadFileRows,
  loadReview,
  loadReviewRows,
  type DecisionInput,
  type ReviewRow,
} from "./reviewApi.ts";
import { ownSkipped, reviewFiles, type ReviewFile } from "./reviewModel.ts";
import { POLLING } from "./useImportStep.ts";
import { bounded, failureOf, type Failure } from "./useReviewStep.ts";
import { isReadAgain, useOnReadAgain } from "./readAgain.ts";

export type QuestionsView =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  /** ENG-08@engine FR 16: files have to be read again; nothing else of the batch is read or saved. */
  | { readonly kind: "readAgain" }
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
      /** IMP-08@main-flows FR 6: the account of a skipped «Рахунки»; null — the step was not skipped. */
      readonly account: AccountSummary | null;
    };

/** By file with no account of its own: the keys (`a0`…) of its accounts the person decided where to write. */
type Unbound = ReadonlyMap<string, ReadonlySet<string>>;

/** The keys of the file's accounts decided «Це мій наявний» or «Створити рахунок», and of those added to such one. */
function decidedKeys(decisions: readonly DecisionInput[], fileId: string): ReadonlySet<string> {
  const of = decisions.flatMap((x) => (x.kind === "file-account" && x.fileId === fileId ? [x] : []));
  const chosen = new Set(
    of.flatMap((x) => (x.action === "existing" || x.action === "create" ? [x.account] : [])),
  );
  const added = of.filter((x) => x.action === "merge" && x.into !== undefined && chosen.has(x.into));
  return new Set([...chosen, ...added.map((x) => x.account)]);
}

/**
 * The server names the answer it dropped (its `DEPENDENTS` and refused answers), the reading names the field that asks
 * it again (ENG-08@engine FR 7). A name not here is the same on both sides.
 */
const OPENED_BY: Readonly<Record<string, readonly string[]>> = {
  // The second name: the same question of a debt account.
  moneyOrDebt: ["money-or-debt", "balance-sign"],
  roles: ["amount", "balance"],
  states: ["state"],
  recordClasses: ["record-class"],
  dateOrder: ["date-order"],
  oldYear: ["old-year"],
  primaryDate: ["primary-date"],
  currency: ["currency", "row-currency"],
  debited: ["row-amount"],
  feeIncluded: ["fee"],
  split: ["accounts-split"],
  owners: ["owner"],
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** The pages of the file's rows read to find the date question's example row. */
const VALUE_PAGES = 30;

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
 * All rows of the file the review calls errors. `decided` — of a file with no account of its own, else undefined: the
 * review judges the rows of a decided account as the apply does, so all its errors are asked about. The currency of the
 * other rows is not known before «Рахунки» decides: nobody is asked about them and «Пропустити» never drops them.
 */
async function errorRows(
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
  fileId: string,
  decided: ReadonlySet<string> | undefined,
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
  if (!decided) return rows;
  const waits = (x: ReviewRow) =>
    x.issue === "currency" &&
    x.flags.includes("currency-missing") &&
    !x.flags.some((f) => FEE_FLAGS.has(f)) &&
    !(x.account !== null && decided.has(x.account));
  return rows.filter((x) => !waits(x));
}
const FEE_FLAGS: ReadonlySet<string> = new Set(["fee-unreadable", "fee-basis-unknown"]);
const isRows = (x: readonly ReviewRow[] | Failed): x is readonly ReviewRow[] => Array.isArray(x);

/**
 * IMP-08@main-flows FR 12 (G16): the state of the step «Перевірка» — the batch, its parse and readiness, and per file what
 * the questions are made of: the review, the duplicate preview, the first rows that ask something and the answers given
 * so far. One answer is one `POST …/decisions`; afterwards everything is read again (the page keeps showing the old data
 * meanwhile, so the cards do not jump).
 */
/** `probe` only looks (another step asks whether the check is quiet): nothing is recorded. */
export function useQuestionsStep(batchId: string, probe = false) {
  const api = useAuthApi();
  const [view, setView] = useState<QuestionsView>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [deciding, setDeciding] = useState(false);
  const [decisionFailure, setDecisionFailure] = useState<Failure | null>(null);
  // ENG-08@engine: the card being answered, the answer that failed and the fields an answer opened again, by file.
  const [posting, setPosting] = useState<ReadonlySet<string>>(new Set());
  // Answered, and held as posting until a read started after the answer has ended: its parse is the one to answer next.
  const answered = useRef(new Set<string>());
  const release = useCallback((ids: readonly string[]) => {
    for (const id of ids) answered.current.delete(id);
    setPosting((s) => new Set([...s].filter((id) => !ids.includes(id))));
  }, []);
  const [cardFailures, setCardFailures] = useState<ReadonlyMap<string, CardFailure>>(new Map());
  const [reopened, setReopened] = useState<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
  // What an answer of the card made the person choose or type again.
  const notes = useAnswerNotes();
  // A name goes to the server as typed text: without the no-break spaces the screen's texts carry.
  const { t } = useI18n();
  const neutral = useRef<(currency: string | null) => string>(() => "");
  neutral.current = (currency) =>
    (currency ? t("importAccounts.name.currency", { currency }) : t("importAccounts.name.file")).replace(
      /\u00a0/g,
      " ",
    );
  const { answered: note, chosenAgain } = notes;

  useEffect(() => {
    let live = true;
    const reread = [...answered.current];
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
        if (p.data.files.some((f) => f.readAgain)) {
          setView({ kind: "readAgain" });
          return;
        }
        const read = new Set(p.data.files.filter((f) => f.state === "parsed").map((f) => f.fileId));
        const compared = b.data.fileList
          .filter((f) => f.status === "accepted" && read.has(f.id))
          .map((f) => f.id);
        // Recorded before the readiness is asked, which names an account not decided yet.
        const account = probe
          ? null
          : await takeSkippedAccount(api, batchId, b.data, p.data, (c) => neutral.current(c));
        if (!live) return;
        if (account === REREAD) continue;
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
            .map((x) => [x.fileId, decidedKeys(d.data, x.fileId)]),
        );
        const entries = await Promise.all(
          listed.map(async (f): Promise<readonly [string, FileData] | Failed> => {
            // Only a file whose new reading left something open: with the engine off no request is added.
            const [engine, review, dups, clarifying, signs] = await Promise.all([
              f.engine?.length ? bounded(loadReading(api, batchId, f.fileId)) : null,
              bounded(loadReview(api, batchId, f.fileId)),
              bounded(loadDuplicates(api, batchId, f.fileId)),
              bounded(loadReviewRows(api, batchId, f.fileId, "needs-clarification", null)),
              bounded(loadReviewRows(api, batchId, f.fileId, "sign-unconfirmed", null)),
            ]);
            if (engine && !engine.ok) return engine;
            if (!review.ok) return review;
            const dateRow = async (fileId: string, r: typeof review.data) => {
              const ex = dateExample(r);
              return ex ? rowWithDate(api, batchId, fileId, ex[ex.system]) : null;
            };
            if (!dups.ok) return dups;
            // Every error row of the file: the question names their reasons and lists them.
            // ENG-08@engine: while the card waits nothing shows them; only a typed row is still checked against them.
            const waits = !!f.engine?.length;
            const typed = d.data.some((x) => x.kind === "row-fields" && x.fileId === f.fileId);
            const errorItems =
              waits && !typed ? [] : await errorRows(api, batchId, f.fileId, unbound.get(f.fileId));
            if (!isRows(errorItems)) return errorItems;
            const { counts } = review.data;
            const shown = {
              ...review.data,
              counts: { ...counts, states: { ...counts.states, error: errorItems.length } },
            };
            // After the rows are skipped no error is left: the first skipped row stands for the answered question.
            const skipped =
              !waits && errorItems.length === 0
                ? await bounded(loadReviewRows(api, batchId, f.fileId, "excluded", null))
                : null;
            const first = errorItems[0] ?? (skipped?.ok ? skipped.data.items[0] : undefined);
            return [
              f.fileId,
              {
                review: shown,
                reading: engine?.data.reading ?? null,
                duplicates: dups.data.items,
                toWrite: dups.data.toWrite,
                clarifying: clarifying.ok ? clarifying.data.items : [],
                firstError: first ? { row: first.row } : null,
                errorRows: errorItems,
                dateRow: await dateRow(f.fileId, review.data),
                firstSign: signs.ok ? (signs.data.items[0]?.row ?? null) : null,
                signRows: signs.ok ? signs.data.items : [],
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
          account,
        });
        return;
      }
    })().then(() => {
      if (live && reread.length > 0) release(reread);
    });
    return () => {
      live = false;
    };
  }, [api, batchId, probe, round, release]);

  const questions: readonly Question[] = useMemo(
    () => (view.kind === "ready" ? questionsOf(view.files, view.data, view.readiness) : []),
    [view],
  );
  const clear = useMemo(() => (view.kind === "ready" ? clearRows(view.files, view.data) : 0), [view]);

  const held = useMemo(() => (view.kind === "ready" ? heldRows(view.data) : 0), [view]);

  /** Sends the answers (200 a request), then reads the batch again. */
  const answer = useCallback(
    async (decisions: readonly DecisionInput[]) => {
      setDeciding(true);
      setDecisionFailure(null);
      for (let i = 0; i < decisions.length; i += 200) {
        const o = await bounded(decide(api, batchId, decisions.slice(i, i + 200)));
        if (!o.ok) {
          // The listener below reads the step again and shows the panel.
          if (!isReadAgain(o)) setDecisionFailure(failureOf(o));
          // Chosen for an older reading: the step is read again, else every repeat names the same one.
          if (o.kind === "problem" && o.problem.code === "BATCH_STATE_CONFLICT") setRound((n) => n + 1);
          setDeciding(false);
          return false;
        }
      }
      chosenAgain(decisions);
      setRound((n) => n + 1);
      setDeciding(false);
      return true;
    },
    [api, batchId, chosenAgain],
  );

  /** ENG-08@engine FR 5, FR 7: one tap about a reading shown; on 409 nothing is taken and the card says so. */
  const send = useCallback(
    async <T>(
      fileId: string,
      request: () => Promise<Outcome<T>>,
    ): Promise<{ data: T | null; again: boolean }> => {
      setPosting((s) => new Set(s).add(fileId));
      setCardFailures((m) => new Map([...m].filter(([id]) => id !== fileId)));
      const o = await bounded(request());
      if (isReadAgain(o)) {
        release([fileId]);
        return { data: null, again: false };
      }
      const conflict = !o.ok && o.kind === "problem" && o.problem.code === "BATCH_STATE_CONFLICT";
      if (!o.ok) setCardFailures((m) => new Map(m).set(fileId, { conflict, failure: failureOf(o) }));
      if (o.ok || conflict) {
        answered.current.add(fileId);
        setRound((n) => n + 1);
      } else release([fileId]);
      return { data: o.ok ? o.data : null, again: o.ok || conflict };
    },
    [release],
  );

  const answerCard = useCallback(
    async (fileId: string, parseId: string, set: Answers, clear?: Cleared) => {
      const { data, again } = await send(fileId, () => sendAnswer(api, batchId, fileId, parseId, set, clear));
      if (data) {
        const opened = data.reopened.flatMap(({ table, field }) =>
          (OPENED_BY[field] ?? [field]).map((name) => fieldKey({ table, field: name })),
        );
        setReopened((m) => new Map(m).set(fileId, new Set(opened)));
        note(fileId, data, set);
      }
      return data ? "saved" : again ? "conflict" : null;
    },
    [api, batchId, send, note],
  );

  /** ENG-07@engine FR 14, IMP-17 FR 2: the look and the balance choice; resolves to whether it was taken. */
  const decideReading = useCallback(
    (fileId: string, decision: DecisionInput) =>
      send(fileId, () => decide(api, batchId, [decision])).then(({ data }) => {
        if (data !== null) chosenAgain([decision]);
        return data !== null;
      }),
    [api, batchId, send, chosenAgain],
  );

  const reload = useCallback(() => {
    setView({ kind: "loading" });
    setReopened(new Map());
    setCardFailures(new Map());
    setRound((n) => n + 1);
  }, []);

  // Reads the step again in place (no «loading» view): decisions were saved outside `answer`.
  const refresh = useCallback(() => setRound((n) => n + 1), []);
  useOnReadAgain(
    batchId,
    useCallback(() => setView({ kind: "readAgain" }), []),
  );

  return {
    view,
    questions,
    clear,
    held,
    round,
    refresh,
    answer,
    deciding,
    decisionFailure,
    reload,
    answerCard,
    posting,
    cardFailures,
    reopened,
    notes,
    decideReading,
  };
}
