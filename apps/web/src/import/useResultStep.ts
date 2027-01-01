import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { armApply, takeApplyIntent } from "./applyIntent.ts";
import { armNewPairs } from "./newPairs.ts";
import { loadBatch, loadReadiness, type BatchDetail } from "./api.ts";
import { useApplyProgress } from "./useApplyProgress.ts";
import type { Refusal } from "./readiness.ts";
import {
  applyBatch,
  loadResult,
  loadRollbackCounts,
  rerunPairing,
  rollbackBatch,
  stopApply,
  type RollbackCounts,
  type BatchResult,
  type RolledBack,
  type RollbackMode,
} from "./resultApi.ts";
import { newPairRows, refusedRows, type RefusedRow } from "./resultModel.ts";
import { bounded, failureOf, type Failure } from "./useReviewStep.ts";
import { sendSheetDecisions } from "./reimport/sheetDecisions.ts";
import { isReadAgain } from "./readAgain.ts";

type Api = ReturnType<typeof useAuthApi>;
type Failed = Exclude<Outcome<unknown>, { ok: true }>;

/** What the step shows. «applying» is the apply in progress; «refused» the apply that could not write rows (all or nothing). */
export type ResultView =
  | { readonly kind: "loading" }
  /**
   * `sent`: the apply request is on its way — from then on it runs to its end also when the window is closed. `watched`:
   * this page sent none, the batch was found `applying` and is only read until it ends. `noStop`: another member's import,
   * which only its author, the Owner and an Admin stop (as they cancel it, IMP-16@import FR 1).
   */
  | {
      readonly kind: "applying";
      readonly sent?: boolean;
      readonly watched?: boolean;
      readonly noStop?: boolean;
    }
  /** IMP-08@main-flows FR 13: the person stopped the write; nothing of the batch's transactions was added. */
  | { readonly kind: "stopped" }
  /** A reviewed batch, not applied yet, opened without a click on «Застосувати»: nothing is written until the button is pressed. */
  | { readonly kind: "ready" }
  | { readonly kind: "missing" }
  | { readonly kind: "cancelled" }
  | { readonly kind: "not-parsed" }
  /** ENG-08@engine FR 16: files have to be read again before anything is applied. */
  | { readonly kind: "read-again" }
  /** The server does not apply the batch yet (IMP-08@main-flows FR 13); `refusals` null — the reason cannot be read. */
  | { readonly kind: "blocked"; readonly refusals: readonly Refusal[] | null }
  | { readonly kind: "error"; readonly where: "batch" | "apply" | "result"; readonly failure: Failure }
  | {
      readonly kind: "refused";
      readonly failure: Failure;
      readonly rows: readonly RefusedRow[];
      /** All the rows the apply could not write; `rows` names at most 20 of them. */
      readonly refusedRows: number;
      readonly names: ReadonlyMap<string, string>;
    }
  /** IMP-18@main-flows FR 3: the apply came back with 409 `new-pair` — nothing is written; the rows wait on «Перевірка». */
  | {
      readonly kind: "new-pairs";
      readonly rows: readonly RefusedRow[];
      readonly names: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: "done";
      readonly result: BatchResult;
      /** The batch was applied before this visit (opened again, or the apply returned the stored result). */
      readonly already: boolean;
    };

/**
 * #674, #976: while a rolled-back batch still has reversals to write («Партія відкочується», `rollback.reversalsPending`)
 * the result is read again every `ROLLING_BACK_POLL_MS`, at most `ROLLING_BACK_POLLS` times; «Оновити» reads it at once.
 */
export const ROLLING_BACK_POLL_MS = 3_000;
export const ROLLING_BACK_POLLS = 20;

/** A stop that found no write yet (the apply request is still preparing) is asked again after this. */
export const STOP_AGAIN_MS = 1_000;

/** «Зупинити» of the running write. */
export type StopState = "idle" | "stopping" | "failed";

const problemOf = (o: Failed) => (o.kind === "problem" ? o.problem : null);

/**
 * One run per batch at a time: React strict mode runs an effect twice, and a second call of the apply would only join
 * the first (IMP-04 FR 7) — but one request is enough. A step opened again while the run is in flight shows what it shows.
 */
const running = new Map<string, Run>();

interface Run {
  promise: Promise<ResultView>;
  view: ResultView | null;
  readonly listeners: Set<(v: ResultView) => void>;
}

async function run(
  api: Api,
  batchId: string,
  intent: boolean,
  /** The write was watched to its end on this visit: the result is not «applied before». */
  watched: boolean,
  setView: (v: ResultView) => void,
): Promise<ResultView> {
  const b = await loadBatch(api, batchId);
  if (!b.ok) {
    const p = problemOf(b);
    return p?.code === "NOT_FOUND"
      ? { kind: "missing" }
      : { kind: "error", where: "batch", failure: failureOf(b) };
  }
  const state = b.data.state;
  const noStop = b.data.cancelAllowed === false;
  if (state === "cancelled") return { kind: "cancelled" };
  const finished = state === "applied" || state === "rolled-back";
  if (!finished && state !== "parsed" && state !== "needs-review") return { kind: "not-parsed" };
  let already = finished && !watched;
  if (finished && b.data.applying) {
    // IMP-08@main-flows FR 13: the write runs (or a crash left its mark). Without a click nothing is sent, the batch is read.
    if (!intent) return { kind: "applying", sent: true, watched: true, noStop };
    // A click: the idempotent apply (IMP-04 FR 7) joins the write or goes on with an interrupted one.
    setView({ kind: "applying", sent: true, noStop });
    const a = await applyBatch(api, batchId);
    if (!a.ok) return refusal(api, a, b.data);
    already = !a.data.first;
  }
  if (!finished) {
    if (!intent) {
      // Opened by address: a batch the server would refuse says why at once, with no «Застосувати».
      const r = await loadReadiness(api, batchId);
      if (!r.ok && problemOf(r)?.code === "MODULE_UNAVAILABLE")
        return { kind: "error", where: "batch", failure: failureOf(r) };
      if (r.ok && r.data.readAgain) return { kind: "read-again" };
      return r.ok && !r.data.ready ? { kind: "blocked", refusals: r.data.refusals } : { kind: "ready" };
    }
    setView({ kind: "applying" });
    // IMP-04@main-flows FR 4 (scenario 5): a re-imported table's «Взяти» and «Прибрати» go first; the apply then writes
    // only the new rows.
    // ENG-08@engine FR 16: they write to the books, so a batch to read again is stopped before the first of them.
    let stop: ResultView | null = null;
    const sheet = await sendSheetDecisions(
      api,
      batchId,
      b.data.fileList.flatMap((f) => (f.status === "accepted" ? [f.id] : [])),
      async () => {
        const r = await bounded(loadReadiness(api, batchId));
        if (!r.ok) stop = { kind: "error", where: "apply", failure: failureOf(r) };
        else if (r.data.readAgain) stop = { kind: "read-again" };
        return stop === null;
      },
    );
    if (stop) return stop;
    if (isReadAgain(sheet)) return { kind: "read-again" };
    if (!sheet.ok) return { kind: "error", where: "apply", failure: failureOf(sheet) };
    setView({ kind: "applying", sent: true, noStop });
    const a = await applyBatch(api, batchId);
    if (!a.ok) return refusal(api, a, b.data);
    already = !a.data.first;
  }
  const r = await loadResult(api, batchId);
  if (!r.ok) return { kind: "error", where: "result", failure: failureOf(r) };
  return { kind: "done", result: r.data, already };
}

async function refusal(api: Api, o: Failed, batch: BatchDetail): Promise<ResultView> {
  if (isReadAgain(o)) return { kind: "read-again" };
  const failure = failureOf(o);
  const p = problemOf(o);
  if (p?.code === "IMPORT_APPLY_STOPPED") return { kind: "stopped" };
  if (p?.code === "IMPORT_ROWS_REFUSED")
    return {
      kind: "refused",
      failure,
      rows: refusedRows(p.errors),
      refusedRows: p.refusedRows ?? p.errors?.length ?? 0,
      names: new Map(batch.fileList.map((f) => [f.id, f.fileName])),
    };
  const pairs = p?.code === "BATCH_STATE_CONFLICT" ? newPairRows(p.errors) : [];
  if (pairs.length > 0) {
    // The review step shows these pairs; its «Застосувати» applies again.
    armNewPairs(
      batch.id,
      pairs.map((r) => ({ fileId: r.fileId!, row: r.row! })),
    );
    return { kind: "new-pairs", rows: pairs, names: new Map(batch.fileList.map((f) => [f.id, f.fileName])) };
  }
  if (p?.code === "NOT_FOUND") return { kind: "missing" };
  // The problem's text is the same for every refusal: the batch's readiness names the reason.
  if (p?.code === "IMPORT_NOT_READY") {
    const r = await loadReadiness(api, batch.id);
    if (r.ok && r.data.readAgain) return { kind: "read-again" };
    return { kind: "blocked", refusals: r.ok && !r.data.ready ? r.data.refusals : null };
  }
  return { kind: "error", where: "apply", failure };
}

/**
 * IMP-08@PoC c) (wave 2, row 138): the state of the step «Результат». The apply runs only after a click of «Застосувати»
 * (the review step arms a one-shot intent, or the step shows the button itself for a batch opened by address): the batch is
 * read; a batch not applied yet and with an intent is applied (all
 * rows or none, IMP-05 FR 11; the call is idempotent, IMP-04 FR 7, so a retry or a reload never writes twice); a batch applied
 * before is not applied again. Then the result is read — the stored counts and what is left to do after the apply (#673).
 * «Відкотити» sends the rollback and reads the result again.
 */
export function useResultStep(batchId: string) {
  const api = useAuthApi();
  const [view, setView] = useState<ResultView>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [rolling, setRolling] = useState(false);
  const [rollbackFailure, setRollbackFailure] = useState<Failure | null>(null);
  const [rolledBack, setRolledBack] = useState<RolledBack["rollback"] | null>(null);
  const [searching, setSearching] = useState(false);
  const [pairingFailure, setPairingFailure] = useState<Failure | "again" | null>(null);
  const watched = useRef(false);
  const [stopState, setStopState] = useState<StopState>("idle");
  /** The server took a stop: a watched write that ends with the batch not applied was stopped. */
  const stopTaken = useRef(false);
  /** One loop of «Зупинити» at a time; a new number ends the older one. */
  const stopRun = useRef(0);
  // A stop belongs to one write: forgotten once the step no longer shows one (adjusted while rendering).
  if (view.kind !== "applying" && stopState !== "idle") setStopState("idle");
  useEffect(() => {
    if (view.kind !== "applying") stopRun.current += 1;
  }, [view.kind]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    // One run per batch, whatever the round: a new round joins the run in flight instead of starting a second apply.
    const key = batchId;
    // The intent is spent by every visit, also one that joins a run in flight, so none is left for a later visit by address.
    const intent = takeApplyIntent(batchId);
    let r = running.get(key);
    if (!r) {
      const next: Run = { promise: Promise.resolve({ kind: "loading" }), view: null, listeners: new Set() };
      next.promise = run(api, batchId, intent, watched.current, (v) => {
        next.view = v;
        next.listeners.forEach((l) => l(v));
      }).finally(() => running.delete(key));
      running.set(key, next);
      r = next;
    }
    let live = true;
    const listener = (v: ResultView) => {
      if (live) setView(v.kind === "ready" && stopTaken.current ? { kind: "stopped" } : v);
    };
    const entry = r;
    entry.listeners.add(listener);
    if (entry.view) listener(entry.view);
    void entry.promise.then(listener);
    return () => {
      live = false;
      entry.listeners.delete(listener);
    };
  }, [api, batchId, round]);

  const retry = useCallback(() => {
    // «Спробувати ще раз» after a failed or refused apply is a new click on the apply; after a failed read it only reads.
    if (view.kind === "refused" || (view.kind === "error" && view.where === "apply")) armApply(batchId);
    setView({ kind: "loading" });
    setRound((n) => n + 1);
  }, [batchId, view]);

  /** «Застосувати» on this step: the click is the intent. */
  const apply = useCallback(() => {
    if (running.has(batchId)) return;
    armApply(batchId);
    stopTaken.current = false;
    // The stop of the write before: its loop ends and its «Зупиняємо» does not carry over.
    stopRun.current += 1;
    setStopState("idle");
    setView({ kind: "applying" });
    setRound((n) => n + 1);
  }, [batchId]);

  const stop = useCallback(async (): Promise<void> => {
    const mine = ++stopRun.current;
    const over = () => !alive.current || mine !== stopRun.current;
    setStopState("stopping");
    for (;;) {
      // Set before the answer: a watched write can be seen to end before it comes.
      stopTaken.current = true;
      const o = await stopApply(api, batchId);
      if (o.ok && o.data.stopping) return;
      stopTaken.current = false;
      if (over()) return;
      if (!o.ok) return setStopState("failed");
      await new Promise((r) => setTimeout(r, STOP_AGAIN_MS));
      if (over()) return;
    }
  }, [api, batchId]);

  const reading = view.kind !== "applying" || !view.sent ? "off" : view.watched ? "watched" : "sent";
  // The watched write ended (or was given up): the step is read as on any visit without a click.
  const writing = useApplyProgress(api, batchId, reading, view, () => {
    watched.current = true;
    setRound((n) => n + 1);
  });

  const rollback = useCallback(
    async (mode: RollbackMode): Promise<boolean> => {
      setRolling(true);
      setRollbackFailure(null);
      const o = await rollbackBatch(api, batchId, mode);
      if (!alive.current) return false;
      if (!o.ok) {
        setRollbackFailure(failureOf(o));
        setRolling(false);
        return false;
      }
      setRolledBack(o.data.rollback);
      const r = await loadResult(api, batchId);
      if (!alive.current) return true;
      if (r.ok) setView({ kind: "done", result: r.data, already: true });
      else setView({ kind: "error", where: "result", failure: failureOf(r) });
      setRolling(false);
      return true;
    },
    [api, batchId],
  );

  /**
   * Reads the result again (#674, #976). A failed poll keeps what is shown — the next poll or «Оновити» tries again; a failed
   * «Оновити» shows the error with «Спробувати ще раз».
   */
  const polls = useRef(0);
  const refresh = useCallback(
    async (manual: boolean): Promise<void> => {
      if (manual) polls.current = 0;
      const r = await loadResult(api, batchId);
      if (!alive.current) return;
      if (r.ok)
        setView((v) => ({ kind: "done", result: r.data, already: v.kind === "done" ? v.already : true }));
      else if (manual) setView({ kind: "error", where: "result", failure: failureOf(r) });
    },
    [api, batchId],
  );

  const pending = view.kind === "done" ? (view.result.rollback?.reversalsPending ?? 0) : 0;
  useEffect(() => {
    if (pending === 0 || polls.current >= ROLLING_BACK_POLLS) return;
    const id = setTimeout(() => {
      polls.current += 1;
      void refresh(false);
    }, ROLLING_BACK_POLL_MS);
    return () => clearTimeout(id);
    // `view` too: every read schedules the next one while reversals are pending, also when their number stays the same.
  }, [pending, view, refresh]);
  const refreshNow = useCallback(() => void refresh(true), [refresh]);

  const clearRollbackFailure = useCallback(() => setRollbackFailure(null), []);

  /**
   * IMP-03@PoC FR 16, AC12: «Шукати пари знову» after a failed pairing — the server runs it for the batch, then the result
   * is read again (its pairs and the failure as they are now). A failed request or a pairing that failed again leaves the
   * result as it was and shows why (`pairingFailure`: the request's failure, or `again`).
   */
  const searchPairs = useCallback(async (): Promise<void> => {
    setSearching(true);
    setPairingFailure(null);
    const o = await rerunPairing(api, batchId);
    if (!alive.current) return;
    if (!o.ok) {
      setPairingFailure(failureOf(o));
      setSearching(false);
      return;
    }
    if (o.data.pairingFailed) setPairingFailure("again");
    const r = await loadResult(api, batchId);
    if (!alive.current) return;
    // The banner «already applied» stays as this visit showed it.
    if (r.ok) setView((v) => ({ kind: "done", result: r.data, already: v.kind === "done" && v.already }));
    else setView({ kind: "error", where: "result", failure: failureOf(r) });
    setSearching(false);
  }, [api, batchId]);

  return {
    view,
    retry,
    apply,
    writing,
    stop,
    stopState,
    rollback,
    clearRollbackFailure,
    rolling,
    rollbackFailure,
    rolledBack,
    refresh: refreshNow,
    searchPairs,
    searching,
    pairingFailure,
  };
}

/** The state of the counts in the rollback dialog (IMP-16@PoC FR 4). */
export type CountsView =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly counts: RollbackCounts }
  | { readonly kind: "expired" }
  | { readonly kind: "error"; readonly failure: Failure };

/** Reads the counts when `load` is called — on every opening of the dialog and on «Спробувати ще раз»; an older answer is dropped. */
export function useRollbackCounts(batchId: string) {
  const api = useAuthApi();
  const [view, setView] = useState<CountsView>({ kind: "loading" });
  const latest = useRef(0);
  const load = useCallback(() => {
    const mine = ++latest.current;
    setView({ kind: "loading" });
    void loadRollbackCounts(api, batchId).then((o) => {
      if (mine !== latest.current) return;
      if (!o.ok) setView({ kind: "error", failure: failureOf(o) });
      else if (o.data.rollback === null) setView({ kind: "expired" });
      else setView({ kind: "ready", counts: o.data.rollback });
    });
  }, [api, batchId]);
  useEffect(
    () => () => {
      latest.current = -1;
    },
    [],
  );
  return { view, load };
}
