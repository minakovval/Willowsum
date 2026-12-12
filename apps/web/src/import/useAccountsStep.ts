import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { loadActiveAccounts, loadBatch, type AccountItem } from "./api.ts";
import { loadAccountRows, saveAccountDecisions, type AccountRow } from "./accountsApi.ts";
import {
  complete,
  decisionsOf,
  defaultChoice,
  rowId,
  savedChoice,
  shownRows,
  sortRows,
  type Choice,
} from "./accountsModel.ts";
import { failureOf, type Failure } from "./useReviewStep.ts";

const MAX_DECISIONS = 200;

type Failed = Exclude<Outcome<unknown>, { ok: true }>;

/** Why «Створити рахунок» is not offered: 403 — the flag `accounts.manual` is off (or no right), 402 — the plan lacks it. */
export type CreateBlock = "forbidden" | "plan" | null;

const blockOf = (o: Failed): CreateBlock =>
  o.kind === "problem" && o.problem.status === 403
    ? "forbidden"
    : o.kind === "problem" && o.problem.status === 402
      ? "plan"
      : null;

export type AccountsView =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly failure: Failure; readonly where: "batch" | "rows" | "accounts" }
  | { readonly kind: "ready" };

/** What «Додати до іншого…» did last, for «Відмінити» (the prototype's note): the row, its earlier choice and both names. */
export interface Undo {
  readonly id: string;
  readonly name: string;
  readonly target: string;
}

/**
 * IMP-08@main-flows FR 6–8 (G14 part 1): the state of the step «Рахунки». The rows come from the server; a row without
 * a decision gets the default and it is saved at once (decisions are the draft's: nothing is made before «Застосувати»,
 * FR 8). A 403 or 402 on «Створити рахунок» turns that option off for the step and leaves the rows that had it unchosen.
 */
export function useAccountsStep(batchId: string) {
  const api = useAuthApi();
  const [view, setView] = useState<AccountsView>({ kind: "loading" });
  const [rows, setRows] = useState<readonly AccountRow[]>([]);
  const [existing, setExisting] = useState<readonly AccountItem[]>([]);
  const [choices, setChoices] = useState<ReadonlyMap<string, Choice>>(new Map());
  const [block, setBlock] = useState<CreateBlock>(null);
  const [saveFailed, setSaveFailed] = useState(false);
  const [undo, setUndo] = useState<Undo | null>(null);
  const [round, setRound] = useState(0);
  const alive = useRef(true);
  const current = useRef(choices);
  /** The choice a row had before «Додати до іншого…», for «Відмінити». */
  const before = useRef(new Map<string, Choice>());

  useEffect(() => {
    current.current = choices;
  }, [choices]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Saves the choices of the rows; a refusal of «Створити рахунок» (403, 402) is the step's, not an error. */
  const save = useCallback(
    async (all: readonly AccountRow[], changed: ReadonlyMap<string, Choice>): Promise<boolean> => {
      let pending = changed;
      for (let attempt = 0; attempt < 2; attempt++) {
        const decisions = all.flatMap((r) => {
          const c = pending.get(rowId(r));
          return c ? decisionsOf(r, c, all) : [];
        });
        if (decisions.length === 0) return true;
        // The API takes up to 200 decisions a request: all of them go, in batches.
        let refused: Failed | null = null;
        for (let i = 0; i < decisions.length; i += MAX_DECISIONS) {
          const chunk = decisions.slice(i, i + MAX_DECISIONS);
          const out = await saveAccountDecisions(api, batchId, chunk);
          if (!alive.current) return false;
          if (!out.ok) {
            const why = blockOf(out);
            if (!why || !chunk.some((d) => d.action === "create")) {
              setSaveFailed(true);
              return false;
            }
            refused = out;
            break;
          }
        }
        if (!refused) {
          setSaveFailed(false);
          return true;
        }
        const why = blockOf(refused);
        setBlock(why);
        // The rows that had «Створити рахунок» have no choice now: the person picks another one.
        setChoices((old) => {
          const next = new Map(old);
          for (const [id, c] of old) if (c.action === "create") next.set(id, { action: "existing" });
          return next;
        });
        // The other answers of the same request were refused with it (all or none): they are saved without it.
        pending = new Map([...pending].filter(([, c]) => c.action !== "create"));
      }
      return false;
    },
    [api, batchId],
  );

  useEffect(() => {
    let live = true;
    void (async () => {
      const b = await loadBatch(api, batchId);
      if (!live) return;
      if (!b.ok) {
        setView(
          b.kind === "problem" && b.problem.status === 404
            ? { kind: "missing" }
            : { kind: "error", failure: failureOf(b), where: "batch" },
        );
        return;
      }
      const [r, a] = await Promise.all([loadAccountRows(api, batchId), loadActiveAccounts(api)]);
      if (!live) return;
      if (!r.ok) return setView({ kind: "error", failure: failureOf(r), where: "rows" });
      if (!a.ok) return setView({ kind: "error", failure: failureOf(a), where: "accounts" });
      const sorted = sortRows(r.data.accounts);
      const ids = new Map<string, string>();
      for (const row of sorted)
        for (const p of row.parts) ids.set(`${p.fileId}|${p.key ?? "own"}`, rowId(row));
      const initial = new Map<string, Choice>();
      const fresh = new Map<string, Choice>();
      for (const row of sorted) {
        const saved = savedChoice(row, ids);
        if (saved) initial.set(rowId(row), saved);
        else if (row.accountId) {
          // A file already bound to an account (chosen on its card or found): that account, nothing to save.
          initial.set(rowId(row), { action: "existing", accountId: row.accountId });
        } else if (!row.awaitsConfirmation) {
          const d = defaultChoice(row, a.data);
          initial.set(rowId(row), d);
          fresh.set(rowId(row), d);
        }
      }
      setRows(sorted);
      setExisting(a.data);
      setChoices(initial);
      setView({ kind: "ready" });
      await save(sorted, fresh);
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, round, save]);

  const choose = useCallback(
    (id: string, choice: Choice, remember?: Undo) => {
      const next = new Map(current.current);
      const old = next.get(id);
      if (choice.action === "merge" && old && old.action !== "merge") before.current.set(id, old);
      next.set(id, choice);
      setChoices(next);
      setUndo(remember ?? null);
      // A choice that is not complete yet (an account or a row still to pick) is kept here and saved when it is.
      if (complete(choice)) void save(rows, new Map([[id, choice]]));
    },
    [rows, save],
  );

  const shown = useMemo(() => shownRows(rows, choices), [rows, choices]);
  const unresolved = shown.filter((s) => !complete(choices.get(s.id)) || s.row.awaitsConfirmation).length;
  const waiting = useMemo(
    () => [...new Set(rows.filter((r) => r.awaitsConfirmation).flatMap((r) => r.parts.map((p) => p.fileId)))],
    [rows],
  );

  /** FR 7: «Підтвердити рахунки» of the wide format's columns; then the rows are read again with their defaults. */
  const confirm = useCallback(async () => {
    const out = await saveAccountDecisions(
      api,
      batchId,
      waiting.map((fileId) => ({ kind: "file-accounts-confirm" as const, fileId })),
    );
    if (!alive.current) return;
    if (out.ok) setRound((n) => n + 1);
    else setSaveFailed(true);
  }, [api, batchId, waiting]);

  return {
    view,
    rows,
    shown,
    existing,
    choices,
    block,
    saveFailed,
    undo,
    unresolved,
    waiting,
    choose,
    confirm,
    reload: () => {
      setView({ kind: "loading" });
      setRound((n) => n + 1);
    },
    /** «Відмінити»: the row has the choice it had before it was added to another. */
    undoMerge: (id: string) => choose(id, before.current.get(id) ?? { action: "create" }),
  };
}
