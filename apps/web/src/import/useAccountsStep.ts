import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import type { FileInfo } from "./AccountJoin.tsx";
import { loadActiveAccounts, loadBatch, loadParse, loadReadiness, type AccountItem } from "./api.ts";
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
  codeName,
  complete,
  currencyUnknown,
  decisionsOf,
  defaultChoice,
  joinedOffer,
  namedFromFile,
  pluralForm,
  splitDecisions,
  reoffered,
  maskTail,
  offeredBalance,
  proposedOf,
  rowId,
  savedChoice,
  shownRows,
  sortRows,
  nameFromStem,
  stemOf,
  type Choice,
  type Facts,
} from "./accountsModel.ts";
import type { DecisionInput } from "./reviewApi.ts";
import { bounded, failureOf, type Failure } from "./useReviewStep.ts";
import type { Undone } from "./engine/AnswerNotes.tsx";
import { POLLING, sleep } from "./useImportStep.ts";
import { loadEngineFiles, type EngineFile } from "./engine/accountFiles.ts";
import { isReadAgain, useReadAgainOnce } from "./readAgain.ts";

const MAX_DECISIONS = 200;
/** How many refused rows one save takes out and tries again without; the rest stay unsaved. */
const MAX_REFUSALS = 20;

/** A save that failed for no row's sake: «busy» — the file is still being read, «general» — anything else. */
export type SaveFailure = "busy" | "general";

/** The server still reads a file of the batch. */
const isBusy = (o: Outcome<unknown>): boolean =>
  !o.ok && o.kind === "problem" && o.problem.code === "BATCH_STATE_CONFLICT";

const saveFailureOf = (o: Failed): SaveFailure => (isBusy(o) ? "busy" : "general");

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
  | { readonly kind: "readAgain" }
  | { readonly kind: "error"; readonly failure: Failure; readonly where: "batch" | "rows" | "accounts" }
  | { readonly kind: "ready" };

/** What «Додати до іншого…» did last, for «Відмінити» (the prototype's note): the row, its earlier choice and both names. */
export interface Undo {
  readonly id: string;
  readonly name: string;
  readonly target: string;
}

/** How many times the parse is asked, `POLLING.ms` apart, while the server reads a file again. */
const REREAD_TRIES = 30;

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

/** ENG-08@engine FR 4: an account of files the new engine read; a joined one keeps the table with its controls. */
export const isEngineRow = (r: AccountRow, engine: ReadonlyMap<string, EngineFile>): boolean =>
  !r.joined && !r.offer && r.parts.every((p) => engine.has(p.fileId));

/** Whether a row read again is the same account of the file: a listed one while its name, days and currency are. */
export const sameListed = (before: AccountRow | undefined, now: AccountRow | undefined): boolean => {
  const told = (r: AccountRow) => JSON.stringify([r.name, r.period?.from, r.period?.to, r.currency]);
  return !before || (!!now && (now.parts[0]!.key === null || told(before) === told(now)));
};

type Listed = ReadonlyMap<string, AccountRow>;
/** A choice after the rows are read again: gone when its account, or the one it adds it to, is another one now. */
const keptChoice = (c: Choice | undefined, id: string, before: Listed, now: Listed): Choice | undefined =>
  [id, c?.into ?? id].every((at) => sameListed(before.get(at), now.get(at))) ? c : undefined;
const byId = (rows: readonly AccountRow[]) => new Map(rows.map((r) => [rowId(r), r]));

/** What names a file's account that the file does not name, and what one file of a joined row is made with. */
interface Naming {
  readonly files: ReadonlyMap<string, string>;
  readonly banks: ReadonlyMap<string, string>;
  readonly details: ReadonlyMap<string, FileDetail>;
  several(files: number): string;
  /** The name of an account of a file whose own name is only a code. */
  neutral(currency: string | null): string;
}

interface FileDetail {
  readonly mask: string | null;
  readonly currency: string | null;
  readonly period: FileInfo["period"];
}

/** The rows as shown: by the number of transactions, the file's one unnamed account named from the file. */
const arranged = (rows: readonly AccountRow[], naming: Naming) =>
  sortRows(namedFromFile(rows, naming.files, naming.banks, naming.several, naming.neutral));

/** The row of every file account, by «file|key», for a saved «Додати до іншого…». */
const idsOf = (rows: readonly AccountRow[]): ReadonlyMap<string, string> =>
  new Map(rows.flatMap((r) => r.parts.map((p) => [`${p.fileId}|${p.key ?? "own"}`, rowId(r)] as const)));

/**
 * IMP-08@main-flows FR 6–8 (G14 part 1): the state of the step «Рахунки». The rows come from the server; a row without
 * a decision gets the default and it is saved at once (decisions are the draft's: nothing is made before «Застосувати»,
 * FR 8). A 403 or 402 on «Створити рахунок» turns that option off for the step and leaves the rows that had it unchosen.
 */
export function useAccountsStep(
  batchId: string,
  onAnswered: (fileId: string, data: Undone) => void,
  onChosen: (made: readonly DecisionInput[]) => void,
) {
  const api = useAuthApi();
  const { t, locale } = useI18n();
  /** IMP-08@main-flows FR 21: the neutral name of an account of several files; read when the rows are read. */
  const several = useRef<(count: number) => string>(() => "");
  // A name goes to the server as typed text: without the no-break spaces the screen's texts carry.
  several.current = (count) =>
    t(`importAccounts.joined.name.${pluralForm(locale, count)}` as MessageKey, { count }).replace(
      /\u00a0/g,
      " ",
    );
  const neutral = useRef<(currency: string | null) => string>(() => "");
  neutral.current = (currency) =>
    (currency ? t("importAccounts.name.currency", { currency }) : t("importAccounts.name.file")).replace(
      /\u00a0/g,
      " ",
    );
  const [files, setFiles] = useState<ReadonlyMap<string, FileInfo>>(new Map());
  const [engine, setEngine] = useState<ReadonlyMap<string, EngineFile>>(new Map());
  /** The split that «Об’єднати назад» takes back: how many files, and the decisions of the row before it. */
  const [split, setSplit] = useState<{
    readonly id: string;
    readonly count: number;
    readonly back: readonly FileAccountDecision[];
  } | null>(null);
  const [regrouping, setRegrouping] = useState(false);
  const busy = useRef(false);
  /** The regrouping and the reading of the step in flight: neither draws or sends over the other. */
  const grouping = useRef<Promise<void>>(Promise.resolve());
  const reading = useRef<Promise<void>>(Promise.resolve());
  /** Who waits for the next reading of the step, and the one a currency asked for. */
  const rereads = useRef<(() => void)[]>([]);
  const redrawn = useRef<Promise<void>>(Promise.resolve());
  /** The rows with an offer to join: their defaults are saved on leaving only, so the offer stays after a reload. */
  const held = useRef(new Set<string>());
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
  /** Rows whose balance changed since the last commit: leaving an untouched field is no answer. */
  const typed = useRef(new Set<string>());
  /** Rows that show the server's offer the person has not chosen: it is named a suggestion. */
  const suggested = useRef(new Set<string>());
  const alive = useRef(true);
  const current = useRef(choices);
  /** A read in place keeps the choices saved since it began. */
  const was = useRef(rows);
  was.current = rows;
  const recent = useRef(new Set<string>());
  const engineSeen = useRef(false);
  /** The rows as listed after a wait for a file read again; null — the rows on screen are the newest. */
  const anew = useRef<Listed | null>(null);
  /** The parse was read at least once: until then nothing says which reading a file had, and nothing is chosen. */
  const parseRead = useRef(false);
  const [parseUnread, setParseUnread] = useState(false);
  /** What names a file's one account that the file does not name, kept for reading the rows again. */
  const naming = useRef<Naming>({
    files: new Map(),
    banks: new Map(),
    details: new Map(),
    several: () => "",
    neutral: () => "",
  });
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
  /** ENG-08@engine FR 16: the panel has stood; what was chosen was for the old reading's rows. */
  const stale = useRef(false);
  /** Reads the step again in place: an answer made the server read a file anew. */
  const refresh = useCallback(() => setRound((n) => n + 1), []);
  const chain = useReadAgainOnce(
    batchId,
    refresh,
    useCallback(() => {
      stale.current = true;
      setView({ kind: "readAgain" });
    }, []),
  );
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /**
   * Waits, a bounded number of times, until the server has no file left to read; false — it still has, or left, or
   * `stopOnFailure` and the question itself failed.
   */
  const settled = useCallback(
    async (stopOnFailure = false) => {
      for (let tries = 0; tries < REREAD_TRIES && alive.current; tries++) {
        const p = await bounded(loadParse(api, batchId));
        // An answer that names nothing pending, `progress` or not, has nothing left to wait for.
        if (p.ok && !p.data.progress?.pending) return alive.current;
        if (!p.ok && stopOnFailure) return false;
        await sleep(POLLING.ms);
      }
      return false;
    },
    [api, batchId],
  );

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
      let waited = false;
      let tries = 0;
      const forget = (id: string) => {
        unsaved.current.delete(id);
        refusals.current.delete(id);
      };
      const shownBefore = byId(all);
      let strayed = false;
      // Read again, a key may name another account of the file: a choice made on the rows before is not sent over it,
      // nor to it («Додати до іншого…»), nor is an offer the server no longer makes. Said, and the step is read anew.
      const dropStrays = () => {
        const listed = anew.current;
        if (!listed) return;
        const next = new Map(current.current);
        const lost = new Map<string, number>();
        let dropped = false;
        for (const [id, c] of [...pending]) {
          const offer = listed.get(id)?.proposed;
          const offered = !suggested.current.has(id) || (!!offer?.sure && offer.accountId === c.accountId);
          if (offered && keptChoice(c, id, shownBefore, listed)) continue;
          dropped = true;
          pending.delete(id);
          forget(id);
          next.delete(id);
          const { fileId } = shownBefore.get(id)!.parts[0]!;
          if (!suggested.current.delete(id)) lost.set(fileId, (lost.get(fileId) ?? 0) + 1);
        }
        if (!dropped) return;
        strayed = true;
        put(next);
        for (const [fileId, count] of lost)
          onAnswered(fileId, { decisionsLost: [{ kind: "file-account", count, accounts: [] }] });
        setRound((n) => n + 1);
      };
      // Publishes what is left unsaved: a failure of no row's sake stays while such a row is left.
      const publish = (failure: SaveFailure | null) => {
        setRefused(new Map(refusals.current));
        const left = [...unsaved.current].some((id) => !refusals.current.has(id));
        setSaveFailed((old) => (left ? (failure ?? old ?? "general") : null));
      };
      dropStrays();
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
          if (decisions.length > 0) chain.saved();
          return whole && !strayed;
        }
        // Not saved: a pending «Далі» stays, and the panel shows on this step.
        if (isReadAgain(failed.out)) {
          for (const id of pending.keys()) unsaved.current.add(id);
          return false;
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
        // The server reads a file again: the same choices are sent once more, by themselves, when it has.
        if (!waited && saveFailureOf(failed.out) === "busy") {
          waited = true;
          const ready = (await settled()) && (await bounded(loadAccountRows(api, batchId)));
          if (!alive.current) return false;
          if (ready && ready.ok) {
            anew.current = byId(arranged(ready.data.accounts, naming.current));
            // The newest choice of the person wins; one that is not complete yet is not sent.
            for (const id of [...pending.keys()]) {
              const now = current.current.get(id);
              const row = shownBefore.get(id);
              if (now && row && complete(now, row)) pending.set(id, now);
              else pending.delete(id);
            }
            dropStrays();
            continue;
          }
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
    [api, batchId, chain, put, settled, onAnswered],
  );
  /**
   * The saves, one after another in the order the choices were made: a later choice is never overwritten by an earlier
   * request (the default, say), and «Далі» and «Підтвердити рахунки» wait for the end of the queue (AC9).
   */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const waitingSaves = useRef(0);
  const save = useCallback(
    (all: readonly AccountRow[], changed: ReadonlyMap<string, Choice>): Promise<boolean> => {
      for (const id of changed.keys()) {
        held.current.delete(id);
        recent.current.add(id);
      }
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
    const waiting = rereads.current.splice(0);
    let drawn = () => {};
    reading.current = new Promise((done) => {
      drawn = done;
    });
    void (async () => {
      await grouping.current; // rows being split or joined are read after it
      await saved(); // a choice on its way is saved first
      recent.current.clear();
      // Nothing chosen before the panel is sent for the new reading.
      if (stale.current) {
        stale.current = false;
        put(new Map());
        unsaved.current.clear();
        refusals.current.clear();
        engineSeen.current = false;
      }
      // Each read is bounded: «Розділити» and «Об’єднати» wait for this reading to end.
      const b = await bounded(loadBatch(api, batchId));
      if (!live) return;
      if (!b.ok) {
        setView(
          b.kind === "problem" && b.problem.status === 404
            ? { kind: "missing" }
            : { kind: "error", failure: failureOf(b), where: "batch" },
        );
        return;
      }
      const [first, a, parse, may, currency] = await Promise.all([
        bounded(loadAccountRows(api, batchId)),
        bounded(loadActiveAccounts(api)),
        bounded(loadParse(api, batchId)),
        loadCanCreateAccounts(api),
        loadSpaceCurrency(api),
      ]);
      let [r, p] = [first, parse];
      // Entered while a file is still being read: the rows and the parse are asked again when it has been.
      if (live && isBusy(r) && (await settled()))
        [r, p] = await Promise.all([
          bounded(loadAccountRows(api, batchId)),
          bounded(loadParse(api, batchId)),
        ]);
      if (!live) return;
      fallbackRef.current = currency;
      setFallback(currency);
      // ENG-08@engine FR 16: an unknown flag state fails readiness too; then nothing of the step is shown.
      if (!p.ok && p.kind === "problem" && p.problem.code === "MODULE_UNAVAILABLE") {
        const ready = await bounded(loadReadiness(api, batchId));
        if (!live) return;
        if (!ready.ok && ready.kind === "problem" && ready.problem.code === "MODULE_UNAVAILABLE")
          return setView({ kind: "error", failure: failureOf(ready), where: "rows" });
      }
      // ENG-08@engine FR 16: no rows, no default and nothing saved until the files are read again.
      if (p.ok && p.data.files.some((f) => f.readAgain)) {
        stale.current = true;
        return setView({ kind: "readAgain" });
      }
      if (!r.ok) return setView({ kind: "error", failure: failureOf(r), where: "rows" });
      if (!a.ok) return setView({ kind: "error", failure: failureOf(a), where: "accounts" });
      // Without the parse, known new-engine files would look old: no default over them.
      if (!p.ok && engineSeen.current)
        return setView({ kind: "error", failure: failureOf(p), where: "rows" });
      if (p.ok) parseRead.current = true;
      const unread = !parseRead.current;
      setParseUnread(unread);
      const read = await loadEngineFiles(api, batchId, p.ok ? p.data.files : []);
      if (!live) return;
      if (!read.ok) return setView({ kind: "error", failure: failureOf(read), where: "rows" });
      // A save refused while the rows were read has put the panel up: nothing is drawn or saved over it.
      if (chain.shut.current) return;
      setEngine(read.data);
      engineSeen.current = read.data.size > 0;
      // FR 7, FR 8: the file's one account that the file does not name is named from the file (its bank or its name).
      const banks = new Map<string, string>();
      if (p.ok) for (const f of p.data.files) if (f.detected?.bank) banks.set(f.fileId, f.detected.bank);
      const details = new Map<string, FileDetail>();
      for (const f of p.ok ? p.data.files : []) {
        const checks = f.checks as {
          currency?: string | null;
          bounds?: Record<string, string | null>;
        } | null;
        const { start, end } = checks?.bounds ?? {};
        details.set(f.fileId, {
          mask: f.detected?.mask ?? null,
          currency: checks?.currency ?? f.detected?.currency ?? null,
          period: start && end ? { from: start, to: end } : null,
        });
      }
      const names = new Map(b.data.fileList.map((f) => [f.id, f.fileName]));
      naming.current = {
        files: names,
        banks,
        details,
        several: (n) => several.current(n),
        neutral: (c) => neutral.current(c),
      };
      setFiles(
        new Map([...names].map(([id, name]) => [id, { name, period: details.get(id)?.period ?? null }])),
      );
      const sorted = arranged(r.data.accounts, naming.current);
      const ids = idsOf(sorted);
      held.current.clear();
      setSplit(null);
      const initial = new Map<string, Choice>();
      const fresh = new Map<string, Choice>();
      // FR 22: accounts of the new engine made here; what the file asks follows from them, so it is read again.
      let made = false;
      const prior = byId(was.current);
      const listed = byId(sorted);
      for (const row of sorted) {
        const id = rowId(row);
        const saved = savedChoice(row, ids);
        // The person's choice the server may not have, or one made with an offered balance that has changed.
        // Read again, a key may name another account of the file: the choice was not made for that one.
        const before = prior.get(id);
        const kept = keptChoice(current.current.get(id), id, prior, listed);
        const again = kept && before ? reoffered(kept, before, row) : kept;
        // A balance being typed is the person's too: no read replaces it before the field is left.
        const own = unsaved.current.has(id) || recent.current.has(id) || typed.current.has(id);
        // A choice still to be completed is the person's alone: the server has nothing of it to show instead.
        if (again && (own || again !== kept || !complete(again, row))) {
          initial.set(id, again);
          if (!complete(again, row)) continue;
          if (row.offer && !saved && !own) held.current.add(id);
          // Half a balance is not sent: the field's own leaving saves it.
          else if (!typed.current.has(id)) fresh.set(id, again);
        } else if (saved) initial.set(id, saved);
        else if (row.accountId) {
          // A file already bound to an account (chosen on its card or found): that account, nothing to save.
          initial.set(rowId(row), { action: "existing", accountId: row.accountId });
        } else if (unread) {
          // The file may be one of the new engine: no default of the screen is shown or saved over it.
          if (kept) initial.set(id, kept);
        } else if (isEngineRow(row, read.data)) {
          // ENG-08@engine FR 4: nothing is chosen beforehand; only the server's sure offer (IMP-08@engine FR 2).
          // IMP-08@main-flows FR 22: in a space with no account there is nothing to choose: the account is made.
          const sure = proposedOf(row, a.data);
          const balances = offeredBalance(row);
          // Sent as the choice itself, not `byDefault`: the server takes a new account for money only then.
          const alone = a.data.length === 0 && may && row.name;
          const d: Choice | undefined =
            kept ??
            (alone
              ? { action: "create", ...(balances ? { balances } : {}) }
              : sure?.proposal.sure
                ? { action: "existing", accountId: sure.account.id }
                : undefined);
          if (!d) continue;
          if (!kept && d.action === "existing") suggested.current.add(id);
          initial.set(id, d);
          if (complete(d, row)) {
            fresh.set(id, d);
            if (!kept && alone) made = true;
          }
        } else if (!row.awaitsConfirmation) {
          let d = defaultChoice(row, a.data);
          // ENG-08@engine FR 4: the screen's own «Створити» of a joined row is no answer to «гроші чи борг».
          if (d.action === "create" && row.joined && row.parts.some((p) => read.data.has(p.fileId)))
            d = { ...d, byDefault: true };
          initial.set(rowId(row), d);
          // A choice that still needs an answer (the account, its currency) is not sent: it would refuse the others.
          if (!complete(d, row)) continue;
          if (row.offer) held.current.add(rowId(row));
          else fresh.set(rowId(row), d);
        }
      }
      // FR 8 (owner, 2026-12-17): without `accounts.create` no row is offered «Створити рахунок»; its rows wait for a choice.
      setMayCreate(may);
      if (!may) {
        for (const [id, c] of initial) if (c.action === "create") initial.set(id, { action: "existing" });
        for (const [id, c] of fresh) if (c.action === "create") fresh.delete(id);
        for (const id of held.current) if (initial.get(id)?.action === "existing") held.current.delete(id);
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
      anew.current = null;
      setExisting(a.data);
      put(initial);
      // The rows are read again: what the server has is on screen, no choice is left unsaved.
      unsaved.current.clear();
      refusals.current.clear();
      setRefused(new Map());
      setSaveFailed(null);
      setView({ kind: "ready" });
      const last = save(sorted, fresh);
      if (made && (await last) && live) {
        // Whoever waits for this reading waits for the next one: «Далі» sees what the new account brought.
        rereads.current.push(...waiting.splice(0));
        setRound((n) => n + 1);
        return;
      }
      drawn();
      await last;
    })().finally(() => {
      drawn();
      for (const done of waiting) done();
    });
    return () => {
      live = false;
    };
  }, [api, batchId, chain, round, save, saved, put, settled]);

  const choose = useCallback(
    (id: string, picked: Choice, remember?: Undo) => {
      let choice = picked;
      suggested.current.delete(id);
      typed.current.delete(id);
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
      setSplit(null);
      // A choice that is not complete yet (an account or a row still to pick) is kept here and saved when it is.
      if (row && complete(choice, row))
        void save(rows, new Map([[id, choice]])).then(async (ok) => {
          if (!ok) return;
          onChosen(decisionsOf(row, choice, rows, fallbackRef.current));
          // ENG-08@engine FR 6: what a file of the new engine asks may follow from the choice: read it again.
          const into = choice.into ? rows.find((x) => rowId(x) === choice.into) : undefined;
          if (![...row.parts, ...(into?.parts ?? [])].some((p) => engine.has(p.fileId))) return;
          await settled();
          if (alive.current) setRound((n) => n + 1);
        });
    },
    [rows, save, put, onChosen, engine, settled],
  );

  /** FR 8: the typed balance of one currency (null — cleared) is kept at once and saved when the field is left. */
  const setBalance = useCallback((id: string, currency: string, amount: string | null) => {
    typed.current.add(id);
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
      // A balance whose save failed is still sent when the field is left again.
      if (!typed.current.delete(id) && !unsaved.current.has(id)) return;
      const c = current.current.get(id);
      const row = rows.find((x) => rowId(x) === id);
      if (row && c?.action === "create" && complete(c, row)) void save(rows, new Map([[id, c]]));
    },
    [rows, save],
  );

  /** ENG-08@engine FR 7: what the last preview said the choice drops, by file: said once the choice is saved. */
  const previewed = useRef<readonly (readonly [string, Undone])[]>([]);
  const previews = useRef(0);
  /** FR 7: what another currency of the row's account would change; nothing is stored. */
  const previewCurrency = useCallback(
    async (id: string, choice: CurrencyChoiceInput): Promise<Outcome<CurrencyPreview>> => {
      const row = was.current.find((x) => rowId(x) === id)!;
      const keys = keysOf(row);
      const asked = ++previews.current;
      const all = await Promise.all(
        keys.map((key) => bounded(previewAccountCurrency(api, batchId, key, choice))),
      );
      const bad = all.find((o) => !o.ok);
      if (bad) return bad;
      // An earlier choice's preview that comes late is not the one applied.
      if (asked === previews.current)
        previewed.current = all.flatMap((o, i) => (o.ok ? [[keys[i]!.fileId, o.data] as const] : []));
      return { ok: true, data: joined(all.flatMap((o) => (o.ok ? [o.data] : []))) };
    },
    [api, batchId],
  );
  /**
   * FR 7: saves the choice after the saves before it, then reads the rows again (the file is read with the choice). The
   * choices of the other rows stay; the row's own decision is sent when its currency is now known.
   */
  const applyCurrency = useCallback(
    async (id: string, choice: CurrencyChoiceInput): Promise<Outcome<unknown>> => {
      const rows = was.current;
      const row = rows.find((x) => rowId(x) === id)!;
      await saved();
      const out = await bounded(saveAccountDecisions(api, batchId, currencyDecisions(keysOf(row), choice)));
      if (!out.ok || !alive.current) return out;
      // The choice is saved from here on: whatever throws is a failed read of the rows, not a failed save.
      try {
        for (const [fileId, data] of previewed.current)
          if (data.reopened?.length || data.decisionsLost?.length) onAnswered(fileId, data);
        // The server reads the file with the choice: the rows are asked when it has. Given up, the read below says so.
        // A failed question ends the wait at once: the dialog is not held for every try.
        await settled(true);
        if (!alive.current) return out;
        const read = await loadAccountRows(api, batchId);
        if (!alive.current) return out;
        if (!read.ok) {
          setView({ kind: "error", failure: failureOf(read), where: "rows" });
          return out;
        }
        const next = arranged(read.data.accounts, naming.current);
        const again = next.find((x) => rowId(x) === id);
        // The new engine read the file again: a key may name another account. This row's currency changed as asked.
        const reread = row.parts.some((p) => engine.has(p.fileId));
        if (reread) {
          const prior = byId(rows);
          if (again) prior.set(id, { ...row, currency: again.currency });
          const listed = byId(next);
          put(new Map([...current.current].filter(([at, c]) => keptChoice(c, at, prior, listed))));
        }
        was.current = next;
        setRows(next);
        anew.current = null;
        const had = current.current.get(id);
        const mine = again && had ? reoffered(had, row, again) : had;
        if (mine && mine !== had) put(new Map(current.current).set(id, mine));
        if (again && mine && complete(mine, again) && !again.offer) void save(next, new Map([[id, mine]]));
        // The new engine read the file again: the next answer needs its new parse.
        if (reread) {
          redrawn.current = new Promise((done) => rereads.current.push(done));
          setRound((n) => n + 1);
        }
      } catch {
        if (alive.current)
          setView({ kind: "error", failure: failureOf({ ok: false, kind: "network" }), where: "rows" });
      }
      return out;
    },
    [api, batchId, engine, save, saved, put, settled, onAnswered],
  );
  /**
   * IMP-08@main-flows FR 22: the currencies picked on the cards, saved by «Далі» one row after another, each read before
   * the next one. False — the server did not take one (said), or the rows read after one are not known or list another
   * account under the key of the next: the step stays, and nothing more is saved.
   */
  const giveCurrencies = useCallback(
    async (picked: readonly (readonly [string, string])[]): Promise<boolean> => {
      setSaveFailed(null);
      const prior = byId(was.current);
      for (const [id, currency] of picked) {
        const rows = was.current;
        const now = rows.find((x) => rowId(x) === id);
        if (!now || !sameListed(prior.get(id), now)) return false;
        const choice = { currency, multiCurrency: false };
        previewed.current = [];
        // What the choice reopens or takes away is told, as the dialog of the currency tells it.
        const seen = await previewCurrency(id, choice);
        const out = seen.ok ? await applyCurrency(id, choice) : seen;
        if (!alive.current) return false;
        if (!out.ok) {
          if (!isReadAgain(out)) setSaveFailed(saveFailureOf(out));
          return false;
        }
        // The rows were not read after the save: what the next key names is not known.
        if (was.current === rows) return false;
        await redrawn.current;
      }
      return alive.current;
    },
    [previewCurrency, applyCurrency],
  );

  /**
   * IMP-08@main-flows FR 21: saves decisions which change which files make a row («Розділити», «Об’єднати»), then reads
   * the rows again. A new account of a row takes the file's closing balance unless one is in the decisions.
   */
  const regroup = useCallback(
    async (decisions: readonly FileAccountDecision[], offerBalances: boolean): Promise<boolean> => {
      if (busy.current) return false;
      busy.current = true;
      setRegrouping(true);
      let done = () => {};
      grouping.current = new Promise((end) => {
        done = end;
      });
      try {
        // A reading under way would draw, and save, the rows as they were before: it ends first.
        await reading.current;
        // The panel «Прочитайте файл ще раз» stands: nothing chosen before it is sent.
        if (!alive.current || stale.current) return false;
        await saved();
        let out = await bounded(saveAccountDecisions(api, batchId, decisions));
        // ENG-08@engine: the server reads a file again — sent once more when it has, as a choice is.
        if (isBusy(out) && !isReadAgain(out) && (await settled()))
          out = await bounded(saveAccountDecisions(api, batchId, decisions));
        if (!alive.current) return false;
        if (!out.ok) {
          if (!isReadAgain(out)) setSaveFailed(saveFailureOf(out));
          return false;
        }
        let read = await bounded(loadAccountRows(api, batchId));
        if (isBusy(read) && (await settled())) read = await bounded(loadAccountRows(api, batchId));
        if (!alive.current) return false;
        if (!read.ok) {
          setView({ kind: "error", failure: failureOf(read), where: "rows" });
          return false;
        }
        const changed = new Set(decisions.map((d) => d.fileId));
        const next = arranged(read.data.accounts, naming.current);
        const ids = idsOf(next);
        const choices = new Map(current.current);
        const fresh = new Map<string, Choice>();
        for (const r of next) {
          if (!r.parts.some((p) => changed.has(p.fileId))) continue;
          const id = rowId(r);
          held.current.delete(id);
          let c = savedChoice(r, ids) ?? defaultChoice(r, existing);
          const offered = offeredBalance(r);
          if (offerBalances && c.action === "create" && !c.balances && offered) {
            c = { ...c, balances: offered };
            fresh.set(id, c);
          }
          choices.set(id, c);
        }
        setRows(next);
        anew.current = null;
        put(choices);
        setUndo(null);
        if (fresh.size > 0) void save(next, fresh);
        return true;
      } finally {
        busy.current = false;
        setRegrouping(false);
        done();
      }
    },
    [api, batchId, existing, put, save, saved, settled],
  );

  /** «Розділити»: every file of the row gets its own account. True when the rows are apart. */
  const splitRow = useCallback(
    async (id: string): Promise<boolean> => {
      const row = rows.find((x) => rowId(x) === id)!;
      const { files: names, banks, details } = naming.current;
      const own = row.parts.map(({ fileId }) => {
        const detail = details.get(fileId);
        const stem = stemOf(names.get(fileId) ?? "");
        const currency = detail?.currency ?? row.currency;
        const fromFile = stem && (codeName(stem) ? neutral.current(currency) : nameFromStem(stem));
        return {
          fileId,
          name: detail?.mask ?? banks.get(fileId) ?? (fromFile || several.current(1)),
          // A currency nobody knows is not sent: the server takes the file's own, or refuses.
          currency,
        };
      });
      const chosen = current.current.get(id);
      const back = decisionsOf(
        row,
        chosen && complete(chosen, row) ? chosen : { action: "create" },
        rows,
        fallbackRef.current,
      );
      if (!(await regroup(splitDecisions(own), true))) return false;
      setSplit({ id, count: own.length, back });
      return true;
    },
    [rows, regroup],
  );
  /** «Об’єднати назад»: the row as it was before «Розділити». */
  const joinBack = useCallback(async (): Promise<string | null> => {
    if (!split || !(await regroup(split.back, false))) return null;
    setSplit(null);
    return split.id;
  }, [split, regroup]);
  /** «Об’єднати»: the offered files become one row; its id, or null when it was not done. */
  const join = useCallback(
    async (fileIds: readonly string[]): Promise<string | null> => {
      const members = fileIds.flatMap((f) => rows.filter((r) => r.parts[0]!.fileId === f));
      const head = members.find((r) => !currencyUnknown(r));
      if (!head) return null;
      const { details } = naming.current;
      const name =
        details.get(head.parts[0]!.fileId)?.mask ?? head.suggestedName ?? several.current(members.length);
      const one = joinedOffer(head, members, name, current.current);
      const decisions = decisionsOf(one.row, one.choice, rows, fallbackRef.current);
      if (!(await regroup(decisions, true))) return null;
      setSplit(null);
      return rowId(head);
    },
    [rows, regroup],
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
    else if (!isReadAgain(out)) setSaveFailed(saveFailureOf(out));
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
      // «Розділити»/«Об’єднати» still waits for the server: leaving now would drop it unsaved.
      if (leaving.current || busy.current) return;
      // Nothing is on its way, nothing has failed and no default is held back: at once.
      if (
        waitingSaves.current === 0 &&
        unsaved.current.size === 0 &&
        held.current.size === 0 &&
        typed.current.size === 0
      )
        return go();
      leaving.current = true;
      // IMP-08@main-flows FR 21: a held default the person never answered is saved as such, also on a later try.
      const marked = new Map(current.current);
      for (const id of held.current) {
        const c = marked.get(id);
        if (c?.action === "create") marked.set(id, { ...c, byDefault: true });
      }
      put(marked);
      // A balance whose field went away before it was left (a failed read of the step, say) was never sent.
      const left = [...typed.current];
      typed.current.clear();
      if (unsaved.current.size > 0 || held.current.size > 0 || left.length > 0) {
        const again = [...new Set([...unsaved.current, ...held.current, ...left])].flatMap(
          (id): [string, Choice][] => {
            const c = current.current.get(id);
            const row = was.current.find((x) => rowId(x) === id);
            return c && row && complete(c, row) ? [[id, c]] : [];
          },
        );
        void save(was.current, new Map(again));
      }
      await saved();
      leaving.current = false;
      // «Розділити»/«Об’єднати» pressed while this waited: it is not left behind.
      if (!alive.current || busy.current || unsaved.current.size > 0) return;
      if (
        shownRows(was.current, current.current, fallbackRef.current).every((s) =>
          complete(current.current.get(s.id), s.row),
        )
      )
        go();
    },
    [save, saved, put],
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
    suggested: suggested.current as ReadonlySet<string>,
    view,
    engine,
    refresh,
    parseUnread,
    files,
    split,
    regrouping,
    splitRow,
    joinBack,
    join,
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
    giveCurrencies,
    waiting,
    facts,
    choose,
    setBalance,
    toggleCurrency,
    commitBalance,
    confirm,
    leave,
    reload: () => {
      chain.reset();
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
