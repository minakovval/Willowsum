import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { loadActiveAccounts, loadBatch, loadParse, type AccountItem } from "./api.ts";
import {
  loadAccountRows,
  type FileAccountDecision,
  loadCanCreateAccounts,
  loadSpaceCurrency,
  refusedDecision,
  saveAccountDecisions,
  type AccountRow,
} from "./accountsApi.ts";
import {
  currencyDecisions,
  previewAccountCurrency,
  type CurrencyChoiceInput,
  type CurrencyPreview,
  type FileAccountKey,
} from "./accountCurrencyApi.ts";
import {
  complete,
  currencyUnknown,
  decisionsOf,
  defaultChoice,
  namedFromFile,
  reoffered,
  maskTail,
  offeredBalance,
  rowId,
  savedChoice,
  shownRows,
  sortRows,
  type Choice,
  type Facts,
} from "./accountsModel.ts";
import { bounded, failureOf, type Failure } from "./useReviewStep.ts";

const MAX_DECISIONS = 200;
/** How many refused rows one save takes out and tries again without; the rest stay unsaved. */
const MAX_REFUSALS = 20;

/** A save that failed for no row's sake: «busy» — the file is still being read, «general» — anything else. */
export type SaveFailure = "busy" | "general";

const saveFailureOf = (o: Failed): SaveFailure =>
  o.kind === "problem" && o.problem.code === "BATCH_STATE_CONFLICT" ? "busy" : "general";

type Failed = Exclude<Outcome<unknown>, { ok: true }>;

/** Why «Створити рахунок» is not offered: 403 — the flag `accounts.manual` is off, 402 — the plan lacks it, `member` — the member lacks `accounts.create`
 * (owner, 2026-12-17: the import permission alone is not enough). */
export type CreateBlock = "forbidden" | "plan" | "member" | null;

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

/** The file accounts one row stands for. */
const keysOf = (r: AccountRow): readonly FileAccountKey[] =>
  r.parts.map((p) => ({ fileId: p.fileId, account: p.key ?? "own" }));

/** One preview of a row that several files make: the counts add up, one file that disagrees is enough. */
function joined(list: readonly CurrencyPreview[]): CurrencyPreview {
  const sum = (pick: (p: CurrencyPreview) => number) => list.reduce((n, p) => n + pick(p), 0);
  return {
    ...list[0]!,
    rowsChanged: sum((p) => p.rowsChanged),
    rowsToAsk: sum((p) => p.rowsToAsk),
    examples: list.flatMap((p) => p.examples).slice(0, 3),
    balanceCheck: list.some((p) => p.balanceCheck === "differs")
      ? "differs"
      : list.some((p) => p.balanceCheck === "unknown")
        ? "unknown"
        : "matches",
  };
}

/** The rows as shown: by the number of transactions, the file's one unnamed account named from the file. */
const arranged = (
  rows: readonly AccountRow[],
  naming: { files: ReadonlyMap<string, string>; banks: ReadonlyMap<string, string> },
) => sortRows(namedFromFile(rows, naming.files, naming.banks));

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
  /** Whether the member holds `accounts.create` — the split makes an account (server #1865); only a help, the server checks. */
  const [mayCreate, setMayCreate] = useState(true);
  const [saveFailed, setSaveFailed] = useState<SaveFailure | null>(null);
  /** The rows whose decision the server refused, with the issue's code; cleared when the row's choice is saved. */
  const [refused, setRefused] = useState<ReadonlyMap<string, string>>(new Map());
  const refusals = useRef(new Map<string, string>());
  /** The rows whose last save failed: «Підтвердити рахунки» is not sent over a choice the server does not have (AC9). */
  const unsaved = useRef(new Set<string>());
  const [facts, setFacts] = useState<ReadonlyMap<string, Facts>>(new Map());
  const [undo, setUndo] = useState<Undo | null>(null);
  const [round, setRound] = useState(0);
  /** IMP-08@main-flows FR 7: the space's currency, for an account made from a file that names none. */
  const [fallback, setFallback] = useState<string | null>(null);
  const fallbackRef = useRef<string | null>(null);
  const alive = useRef(true);
  const current = useRef(choices);
  /** What names a file's one account that the file does not name, kept for reading the rows again. */
  const naming = useRef({ files: new Map<string, string>(), banks: new Map<string, string>() });
  /** The choice a row had before «Додати до іншого…», for «Відмінити». */
  const before = useRef(new Map<string, Choice>());
  /** The choice a column had before «Прибрати колонку», for «Повернути колонку» (FR 7). */
  const beforeSkip = useRef(new Map<string, Choice>());

  /**
   * Keeps the choices and, at once, the ref the handlers read: a handler can run between a commit and the passive
   * effect that would copy the state (a response that lands outside an event), and would then act on a stale map.
   */
  const put = useCallback((next: ReadonlyMap<string, Choice>) => {
    current.current = next;
    setChoices(next);
  }, []);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Saves the choices of the rows; a refusal of «Створити рахунок» (403, 402) is the step's, not an error. */
  const saveNow = useCallback(
    async (all: readonly AccountRow[], changed: ReadonlyMap<string, Choice>): Promise<boolean> => {
      const pending = new Map(changed);
      // The space's currency was not read on load: it is read again before an account is made with it, so another
      // try can succeed (IMP-08@main-flows FR 7).
      if (fallbackRef.current === null && [...pending.values()].some((c) => c.action === "create")) {
        const currency = await loadSpaceCurrency(api);
        if (!alive.current) return false;
        if (currency !== null) {
          fallbackRef.current = currency;
          setFallback(currency);
        }
      }
      let blockedOnce = false;
      let tries = 0;
      const forget = (id: string) => {
        unsaved.current.delete(id);
        refusals.current.delete(id);
      };
      // Publishes what is left unsaved: a failure of no row's sake stays while such a row is left.
      const publish = (failure: SaveFailure | null) => {
        setRefused(new Map(refusals.current));
        const left = [...unsaved.current].some((id) => !refusals.current.has(id));
        setSaveFailed((old) => (left ? (failure ?? old ?? "general") : null));
      };
      for (;;) {
        const decisions: FileAccountDecision[] = [];
        const owners: string[] = [];
        for (const r of all) {
          const c = pending.get(rowId(r));
          if (!c) continue;
          for (const d of decisionsOf(r, c, all, fallbackRef.current)) {
            decisions.push(d);
            owners.push(rowId(r));
          }
        }
        // The API takes up to 200 decisions a request: all of them go, in batches.
        let failed: { out: Failed; from: number; chunk: readonly FileAccountDecision[] } | null = null;
        for (let i = 0; i < decisions.length; i += MAX_DECISIONS) {
          const chunk = decisions.slice(i, i + MAX_DECISIONS);
          const out = await bounded(saveAccountDecisions(api, batchId, chunk));
          if (!alive.current) return false;
          if (!out.ok) {
            failed = { out, from: i, chunk };
            break;
          }
        }
        if (!failed) {
          const whole = [...changed.keys()].every((id) => !refusals.current.has(id) || pending.has(id));
          for (const id of pending.keys()) forget(id);
          publish(null);
          return whole;
        }
        const why = blockOf(failed.out);
        if (why && !blockedOnce && failed.chunk.some((d) => d.action === "create")) {
          blockedOnce = true;
          setBlock(why);
          // The rows that had «Створити рахунок» have no choice now: the person picks another one.
          const refusedNext = new Map(current.current);
          for (const [id, c] of current.current)
            if (c.action === "create") refusedNext.set(id, { action: "existing" });
          put(refusedNext);
          // The other answers of the same request were refused with it (all or none): they are saved without it.
          for (const [id, c] of pending)
            if (c.action === "create") {
              forget(id);
              pending.delete(id);
            }
          continue;
        }
        // IMP-08@main-flows FR 8: all or none — the refused row is marked, taken out, and the rest sent again.
        const bad = refusedDecision(failed.out, failed.chunk.length);
        if (bad && tries < MAX_REFUSALS) {
          tries += 1;
          const id = owners[failed.from + bad.index]!;
          refusals.current.set(id, bad.issue);
          unsaved.current.add(id);
          pending.delete(id);
          continue;
        }
        // These choices were not judged this time: an older refusal of the row is not their reason.
        for (const id of pending.keys()) {
          unsaved.current.add(id);
          refusals.current.delete(id);
        }
        publish(saveFailureOf(failed.out));
        return false;
      }
    },
    [api, batchId, put],
  );
  /**
   * The saves, one after another in the order the choices were made: a later choice is never overwritten by an earlier
   * request (the default, say), and «Далі» and «Підтвердити рахунки» wait for the end of the queue (AC9).
   */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waitingSaves = useRef(0);
  const save = useCallback(
    (all: readonly AccountRow[], changed: ReadonlyMap<string, Choice>): Promise<boolean> => {
      waitingSaves.current += 1;
      const out = queue.current
        .then(() => saveNow(all, changed))
        .finally(() => {
          waitingSaves.current -= 1;
        });
      queue.current = Promise.allSettled([out]);
      return out;
    },
    [saveNow],
  );
  /** Resolves when no save is left, those queued while waiting included. */
  const saved = useCallback(async () => {
    let last: Promise<unknown>;
    do {
      last = queue.current;
      await last;
    } while (last !== queue.current);
  }, []);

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
      const [r, a, p, may, currency] = await Promise.all([
        loadAccountRows(api, batchId),
        loadActiveAccounts(api),
        loadParse(api, batchId),
        loadCanCreateAccounts(api),
        loadSpaceCurrency(api),
      ]);
      if (!live) return;
      fallbackRef.current = currency;
      setFallback(currency);
      if (!r.ok) return setView({ kind: "error", failure: failureOf(r), where: "rows" });
      if (!a.ok) return setView({ kind: "error", failure: failureOf(a), where: "accounts" });
      // FR 7, FR 8: the file's one account that the file does not name is named from the file (its bank or its name).
      const banks = new Map<string, string>();
      if (p.ok) for (const f of p.data.files) if (f.detected?.bank) banks.set(f.fileId, f.detected.bank);
      naming.current = { files: new Map(b.data.fileList.map((f) => [f.id, f.fileName])), banks };
      const sorted = arranged(r.data.accounts, naming.current);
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
          // A choice that still needs an answer (the account, its currency) is not sent: it would refuse the others.
          if (complete(d, row)) fresh.set(rowId(row), d);
        }
      }
      // FR 8 (owner, 2026-12-17): without `accounts.create` no row is offered «Створити рахунок»; its rows wait for a choice.
      setMayCreate(may);
      if (!may) {
        for (const [id, c] of initial) if (c.action === "create") initial.set(id, { action: "existing" });
        for (const [id, c] of fresh) if (c.action === "create") fresh.delete(id);
        setBlock("member");
      }
      // AC30: the bank and the card the statement names. Only a help: when the read fails the rows show without them.
      const named = new Map<string, Facts>();
      if (p.ok)
        for (const f of p.data.files) {
          const tail = maskTail(f.detected?.mask);
          if (f.detected?.bank || tail) named.set(f.fileId, { bank: f.detected?.bank ?? null, card: tail });
        }
      setFacts(named);
      setRows(sorted);
      setExisting(a.data);
      put(initial);
      // The rows are read again: what the server has is on screen, no choice is left unsaved.
      unsaved.current.clear();
      refusals.current.clear();
      setRefused(new Map());
      setSaveFailed(null);
      setView({ kind: "ready" });
      await save(sorted, fresh);
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, round, save, put]);

  const choose = useCallback(
    (id: string, picked: Choice, remember?: Undo) => {
      let choice = picked;
      const next = new Map(current.current);
      const old = next.get(id);
      if (choice.action === "merge" && old && old.action !== "merge") before.current.set(id, old);
      if (choice.action === "skip" && old && old.action !== "skip") beforeSkip.current.set(id, old);
      // «Створити рахунок» again keeps the balance typed before, else the file's own closing balance (FR 8).
      const row = rows.find((x) => rowId(x) === id);
      const given =
        choice.action === "create" && choice.balances === undefined
          ? (old?.balances ?? (row ? offeredBalance(row) : undefined))
          : undefined;
      next.set(id, { ...choice, ...(given ? { balances: given } : {}) });
      put(next);
      choice = next.get(id)!;
      setUndo(remember ?? null);
      // A choice that is not complete yet (an account or a row still to pick) is kept here and saved when it is.
      if (row && complete(choice, row)) void save(rows, new Map([[id, choice]]));
    },
    [rows, save, put],
  );

  /** FR 8: the typed balance of one currency (null — cleared) is kept at once and saved when the field is left. */
  const setBalance = useCallback((id: string, currency: string, amount: string | null) => {
    const old = current.current.get(id);
    if (old?.action !== "create") return;
    const rest = Object.fromEntries(Object.entries(old.balances ?? {}).filter(([c]) => c !== currency));
    const balances = amount === null ? rest : { ...rest, [currency]: amount };
    const next = new Map(current.current);
    next.set(id, {
      action: "create",
      ...(Object.keys(balances).length > 0 ? { balances } : {}),
    });
    current.current = next;
    setChoices(next);
  }, []);
  /**
   * IMP-02@main-flows FR 3, AC3 (G14 part 2): «+ додати ще валюту» — one currency of the file is added to, or taken off, the
   * currencies the apply gives the chosen account as wallets; saved at once as the row's decision.
   */
  const toggleCurrency = useCallback(
    (id: string, currency: string, on: boolean) => {
      const old = current.current.get(id);
      if (old?.action !== "existing" || !old.accountId) return;
      const rest = (old.addCurrencies ?? []).filter((c) => c !== currency);
      const list = (on ? [...rest, currency] : rest).sort();
      const choice: Choice = {
        action: "existing",
        accountId: old.accountId,
        ...(list.length > 0 ? { addCurrencies: list } : {}),
      };
      const next = new Map(current.current);
      next.set(id, choice);
      current.current = next;
      setChoices(next);
      void save(rows, new Map([[id, choice]]));
    },
    [rows, save],
  );
  const commitBalance = useCallback(
    (id: string) => {
      const c = current.current.get(id);
      const row = rows.find((x) => rowId(x) === id);
      if (row && c?.action === "create" && complete(c, row)) void save(rows, new Map([[id, c]]));
    },
    [rows, save],
  );

  /** FR 7: what another currency of the row's account would change; nothing is stored. */
  const previewCurrency = useCallback(
    async (id: string, choice: CurrencyChoiceInput): Promise<Outcome<CurrencyPreview>> => {
      const row = rows.find((x) => rowId(x) === id)!;
      const all = await Promise.all(
        keysOf(row).map((key) => bounded(previewAccountCurrency(api, batchId, key, choice))),
      );
      const bad = all.find((o) => !o.ok);
      if (bad) return bad;
      return { ok: true, data: joined(all.flatMap((o) => (o.ok ? [o.data] : []))) };
    },
    [api, batchId, rows],
  );
  /**
   * FR 7: saves the choice after the saves before it, then reads the rows again (the file is read with the choice). The
   * choices of the other rows stay; the row's own decision is sent when its currency is now known.
   */
  const applyCurrency = useCallback(
    async (id: string, choice: CurrencyChoiceInput): Promise<Outcome<unknown>> => {
      const row = rows.find((x) => rowId(x) === id)!;
      await saved();
      const out = await bounded(saveAccountDecisions(api, batchId, currencyDecisions(keysOf(row), choice)));
      if (!out.ok || !alive.current) return out;
      const read = await loadAccountRows(api, batchId);
      if (!alive.current) return out;
      if (!read.ok) {
        setView({ kind: "error", failure: failureOf(read), where: "rows" });
        return out;
      }
      const next = arranged(read.data.accounts, naming.current);
      setRows(next);
      const again = next.find((x) => rowId(x) === id);
      const had = current.current.get(id);
      const mine = again && had ? reoffered(had, row, again) : had;
      if (mine && mine !== had) put(new Map(current.current).set(id, mine));
      if (again && mine && complete(mine, again)) void save(next, new Map([[id, mine]]));
      return out;
    },
    [api, batchId, rows, save, saved, put],
  );

  const shown = useMemo(() => shownRows(rows, choices, fallback), [rows, choices, fallback]);
  const open = shown.filter((s) => !complete(choices.get(s.id), s.row) || s.row.awaitsConfirmation);
  const unresolved = open.length;
  /** The names of the rows left open only for their account's currency; empty while anything else is open too. */
  const needCurrency =
    open.length > 0 && open.every((s) => choices.get(s.id)?.action === "create" && currencyUnknown(s.row))
      ? open.map((s) => s.row.name)
      : [];
  const waiting = useMemo(
    () => [...new Set(rows.filter((r) => r.awaitsConfirmation).flatMap((r) => r.parts.map((p) => p.fileId)))],
    [rows],
  );

  /** FR 7: «Підтвердити рахунки» of the wide format's columns; then the rows are read again with their defaults. */
  const confirm = useCallback(async () => {
    await saved();
    if (!alive.current || unsaved.current.size > 0) return;
    const out = await saveAccountDecisions(
      api,
      batchId,
      waiting.map((fileId) => ({ kind: "file-accounts-confirm" as const, fileId })),
    );
    if (!alive.current) return;
    if (out.ok) setRound((n) => n + 1);
    else setSaveFailed(saveFailureOf(out));
  }, [api, batchId, saved, waiting]);

  /** «Далі» is on its way: a second press does nothing. */
  const leaving = useRef(false);
  /**
   * IMP-08@main-flows FR 8 (#2264): the next step opens only when every decision is saved — a decision can make the
   * server read the file again, and the next step reads the batch at once. A choice whose save failed is sent again;
   * while one is not saved, or a row has no choice left (a refused «Створити рахунок»), the step stays.
   */
  const leave = useCallback(
    async (go: () => void) => {
      if (leaving.current) return;
      // Nothing is on its way and nothing has failed: at once.
      if (waitingSaves.current === 0 && unsaved.current.size === 0) return go();
      leaving.current = true;
      if (unsaved.current.size > 0) {
        const again = [...unsaved.current].flatMap((id): [string, Choice][] => {
          const c = current.current.get(id);
          const row = rows.find((x) => rowId(x) === id);
          return c && row && complete(c, row) ? [[id, c]] : [];
        });
        void save(rows, new Map(again));
      }
      await saved();
      leaving.current = false;
      if (!alive.current || unsaved.current.size > 0) return;
      if (
        shownRows(rows, current.current, fallbackRef.current).every((s) =>
          complete(current.current.get(s.id), s.row),
        )
      )
        go();
    },
    [rows, save, saved],
  );

  /**
   * IMP-02@main-flows FR 2: the accounts are read again after a split, a join or an undo. A row that had chosen an account
   * that is closed now (a joined one) has no choice again, so the person picks another one; nothing else changes.
   */
  const refreshExisting = useCallback(async () => {
    const a = await loadActiveAccounts(api);
    if (!alive.current) return;
    if (!a.ok) return setView({ kind: "error", failure: failureOf(a), where: "accounts" });
    setExisting(a.data);
    const open = new Set(a.data.map((x) => x.id));
    const next = new Map(current.current);
    for (const [id, c] of current.current)
      if (c.action === "existing" && c.accountId && !open.has(c.accountId))
        next.set(id, { action: "existing" });
    put(next);
  }, [api, put]);

  return {
    view,
    refreshExisting,
    mayCreate,
    rows,
    shown,
    existing,
    choices,
    block,
    saveFailed,
    refused,
    undo,
    unresolved,
    needCurrency,
    spaceCurrency: fallback,
    previewCurrency,
    applyCurrency,
    waiting,
    facts,
    choose,
    setBalance,
    toggleCurrency,
    commitBalance,
    confirm,
    leave,
    reload: () => {
      setView({ kind: "loading" });
      setRound((n) => n + 1);
    },
    /**
     * FR 7: «Повернути колонку» gives the column the choice it had before «Прибрати колонку»; «Створити рахунок» only
     * while it is offered, else the column waits for an account to be chosen.
     */
    restoreColumn: (id: string) => {
      const prev = beforeSkip.current.get(id);
      const fresh: Choice = block === null ? { action: "create" } : { action: "existing" };
      choose(id, prev && !(prev.action === "create" && block !== null) ? prev : fresh);
    },
    /** «Відмінити»: the row has the choice it had before it was added to another. */
    undoMerge: (id: string) => choose(id, before.current.get(id) ?? { action: "create" }),
  };
}
