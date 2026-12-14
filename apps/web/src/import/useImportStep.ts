import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import {
  cancelBatch,
  deleteBatch,
  confirmAccount,
  createBatch,
  loadActiveAccounts,
  loadBatch,
  loadParse,
  loadReadiness,
  MAX_FILE_BYTES,
  moveToHistory,
  problemRejection,
  startParse,
  uploadFiles,
  type AccountItem,
  type AccountRefusal,
  type BatchDetail,
  type FileParse,
} from "./api.ts";
import { draftPath, openDraft, sha256Hex } from "./draft.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { rowsOf, type FileRow, type Local, type Moved } from "./model.ts";

/** How often the parse is read while a file is pending; tests set it low. */
export const POLLING = { ms: 1000 };

export type Failure = Exclude<Outcome<unknown>, { ok: true }>;

export type AccountsState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly accounts: readonly AccountItem[] }
  | { readonly kind: "error"; readonly supportId: string | undefined };

export type BatchState =
  | { readonly kind: "none" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready" }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly supportId: string | undefined };

const supportOf = (o: Failure): string | undefined => (o.kind === "problem" ? o.supportId : undefined);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * IMP-08@PoC a) (wave 2, row 136): the state machine of the step «Рахунок і файли». The first file creates the batch
 * (`POST /v1/import/batches`) and the address becomes `/import/<batch>` (FR 1: a reload returns here); the files go up as
 * one multipart request and each answer is kept apart (IMP-01 FR 6); every accepted file is parsed in the background
 * (`POST …/parse`) and the parse is read until no file is pending; then the readiness says which files still need an
 * account (IMP-05 FR 4). A file's account is chosen by the user through a new parse of that one file.
 */
export function useImportStep(
  batchIdProp: string | null,
  openBatch: (batchId: string) => void,
  presetAccountId: string | null = null,
) {
  const api = useAuthApi();
  const [accounts, setAccounts] = useState<AccountsState>({ kind: "loading" });
  const [accountsRound, setAccountsRound] = useState(0);
  const [batch, setBatch] = useState<BatchState>(batchIdProp ? { kind: "loading" } : { kind: "none" });
  const [files, setFiles] = useState<BatchDetail["fileList"]>([]);
  const [parse, setParse] = useState<ReadonlyMap<string, FileParse>>(new Map());
  const [refusals, setRefusals] = useState<ReadonlyMap<string, AccountRefusal>>(new Map());
  const [locals, setLocals] = useState<readonly Local[]>([]);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [moved, setMoved] = useState<readonly Moved[]>([]);
  /** BUD-21@PoC FR 2: the file whose answer to «що з ним зробити?» could not be saved. */
  const [answerFailed, setAnswerFailed] = useState<string | null>(null);

  const batchId = useRef<string | null>(null);
  const alive = useRef(true);
  const polling = useRef(0);
  const keys = useRef(0);
  /**
   * FLW-17@PoC FR 3, FR 4: the account an account card put in — only one of the space's active accounts. Every file of
   * the step is parsed for it; a file that shows another account gets the warning and the choice (IMP-05 FR 4).
   */
  const preset = useRef<string | null>(null);
  preset.current =
    presetAccountId !== null &&
    accounts.kind === "ready" &&
    accounts.accounts.some((a) => a.id === presetAccountId)
      ? presetAccountId
      : null;

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const o = await loadActiveAccounts(api);
      if (!live) return;
      setAccounts(o.ok ? { kind: "ready", accounts: o.data } : { kind: "error", supportId: supportOf(o) });
    })();
    return () => {
      live = false;
    };
  }, [api, accountsRound]);

  const reloadAccounts = useCallback(() => {
    setAccounts({ kind: "loading" });
    setAccountsRound((n) => n + 1);
  }, []);

  /**
   * Reads the accounts again without the skeleton (a new account made from the step, IMP-08@PoC AC 16): the step
   * and the form over it stay where they are. `false` when the list could not be read.
   */
  const refreshAccounts = useCallback(async (): Promise<boolean> => {
    const o = await loadActiveAccounts(api);
    if (!alive.current) return false;
    if (o.ok) setAccounts({ kind: "ready", accounts: o.data });
    return o.ok;
  }, [api]);

  /** Reads the parse until no file is pending, then the readiness (the files that still need an account). */
  const poll = useCallback(
    async (id: string) => {
      const mine = ++polling.current;
      const current = () => alive.current && polling.current === mine && batchId.current === id;
      for (;;) {
        const p = await loadParse(api, id);
        if (!current()) return;
        if (!p.ok) {
          setRefreshFailed(true);
          return;
        }
        setRefreshFailed(false);
        setParse(new Map(p.data.files.map((f) => [f.fileId, f])));
        if (p.data.progress.pending === 0) break;
        await sleep(POLLING.ms);
        if (!current()) return;
      }
      const r = await loadReadiness(api, id);
      if (!current()) return;
      const left = r.ok ? r.data.refusals.flatMap((x) => (x.code === "confirm-account" ? x.files : [])) : [];
      setRefusals(new Map(left.map((f) => [f.fileId, f])));
    },
    [api],
  );

  /** A batch opened by its address (or a retry): its files, then the parse — started when nobody started it. */
  const resume = useCallback(
    async (id: string) => {
      const b = await loadBatch(api, id);
      if (!alive.current || batchId.current !== id) return;
      if (!b.ok) {
        const missing = b.kind === "problem" && b.problem.code === "NOT_FOUND";
        setBatch(missing ? { kind: "missing" } : { kind: "error", supportId: supportOf(b) });
        return;
      }
      setFiles(b.data.fileList);
      setBatch({ kind: "ready" });
      const accepted = b.data.fileList.filter((f) => f.status === "accepted");
      if (accepted.length === 0) return;
      if (b.data.state === "uploaded") {
        const s = await startParse(
          api,
          id,
          accepted.map((f) => parseFor(f.id, preset.current)),
        );
        if (!alive.current || batchId.current !== id) return;
        if (!s.ok) {
          setRefreshFailed(true);
          return;
        }
      }
      await poll(id);
    },
    [api, poll],
  );

  useEffect(() => {
    if (!batchIdProp || batchIdProp === batchId.current) return;
    batchId.current = batchIdProp;
    setBatch({ kind: "loading" });
    void resume(batchIdProp);
  }, [batchIdProp, resume]);

  const retryResume = useCallback(() => {
    const id = batchId.current;
    if (!id) return;
    setRefreshFailed(false);
    void resume(id);
  }, [resume]);

  const send = useCallback(
    async (sending: readonly Local[]) => {
      const sent = new Set(sending.map((l) => l.key));
      const mark = (phase: "network" | "rejected", code: string | null) =>
        setLocals((all) => all.map((l) => (sent.has(l.key) ? { ...l, phase, code, message: null } : l)));
      setLocals((all) => all.map((l) => (sent.has(l.key) ? { ...l, phase: "uploading", code: null } : l)));
      let id = batchId.current;
      if (!id) {
        const c = await createBatch(api);
        if (!alive.current) return;
        if (!c.ok && c.kind === "problem" && c.problem.code === "IMPORT_DRAFT_EXISTS") {
          // IMP-01@main-flows FR 9: the space has a draft — the same file again opens it (its 30 days start again),
          // and so does any other file: there is one draft per space and it is the user's own.
          const hashes = await Promise.all(sending.flatMap((l) => (l.file ? [sha256Hex(l.file)] : [])));
          const d = await openDraft(api, hashes);
          if (!alive.current) return;
          if (d.ok) {
            window.location.replace(hrefFor(draftPath(d.data.draft.batch.id, d.data.draft.step)));
            return;
          }
        }
        if (!c.ok) {
          mark(
            c.kind === "network" ? "network" : "rejected",
            c.kind === "problem" ? (c.problem.code ?? null) : null,
          );
          return;
        }
        id = c.data.id;
        batchId.current = id;
        setBatch({ kind: "ready" });
        openBatch(id);
      }
      const up = await uploadFiles(
        api,
        id,
        sending.flatMap((l) => (l.file ? [l.file] : [])),
      );
      if (!alive.current || batchId.current !== id) return;
      if (!up.ok) {
        // Every file was refused: the first reason comes as a problem with the rejection's code (IMP-01 FR 6).
        mark(
          up.kind === "network" ? "network" : "rejected",
          problemRejection(up)?.code ?? (up.kind === "problem" ? (up.problem.code ?? null) : null),
        );
        return;
      }
      const refused: Local[] = up.data.refused.map((r) => ({
        key: `l${++keys.current}`,
        name: r.fileName,
        size: null,
        file: null,
        phase: "rejected",
        code: r.rejection.code,
        message: r.rejection.message,
      }));
      setLocals((all) => [...all.filter((l) => !sent.has(l.key)), ...refused]);
      const b = await loadBatch(api, id);
      if (!alive.current || batchId.current !== id) return;
      if (b.ok) setFiles(b.data.fileList);
      const accepted = up.data.files.filter((f) => f.status === "accepted");
      if (accepted.length === 0) return;
      const s = await startParse(
        api,
        id,
        accepted.map((f) => parseFor(f.id, preset.current)),
      );
      if (!alive.current || batchId.current !== id) return;
      if (!s.ok) {
        setRefreshFailed(true);
        return;
      }
      setParse((old) => new Map([...old, ...accepted.map((f) => [f.id, pendingOf(f.id)] as const)]));
      await poll(id);
    },
    [api, openBatch, poll],
  );

  /** The files the user picked or dropped: too large ones are refused here (FR 13), the rest go up together. */
  const addFiles = useCallback(
    (picked: readonly File[]) => {
      const added: Local[] = picked.map((file) => {
        const big = file.size > MAX_FILE_BYTES;
        return {
          key: `l${++keys.current}`,
          name: file.name,
          size: file.size,
          file,
          phase: big ? "rejected" : "uploading",
          code: big ? "FILE_TOO_LARGE" : null,
          message: null,
        };
      });
      setLocals((all) => [...all, ...added]);
      const sending = added.filter((l) => l.phase === "uploading");
      if (sending.length > 0) void send(sending);
    },
    [send],
  );

  const retryUpload = useCallback(
    (key: string) => {
      const l = locals.find((x) => x.key === key);
      if (l?.file) void send([l]);
    },
    [locals, send],
  );

  const dismiss = useCallback((key: string) => setLocals((all) => all.filter((l) => l.key !== key)), []);

  /** A file whose parse failed is parsed again (the same file, the same batch). */
  const retryParse = useCallback(
    async (fileId: string) => {
      const id = batchId.current;
      if (!id) return;
      setParse((old) => new Map([...old, [fileId, pendingOf(fileId)]]));
      const s = await startParse(api, id, [parseFor(fileId, preset.current)]);
      if (!alive.current || batchId.current !== id) return;
      if (!s.ok) {
        setRefreshFailed(true);
        return;
      }
      await poll(id);
    },
    [api, poll],
  );

  /** FR 2: the file's account. The same account the file shows evidence against is confirmed; another is parsed for. */
  const choose = useCallback(
    async (fileId: string, accountId: string) => {
      const id = batchId.current;
      if (!id) return;
      setSaveFailed(null);
      const own = parse.get(fileId);
      if (own?.accountId === accountId && refusals.has(fileId)) {
        const o = await confirmAccount(api, id, fileId);
        if (!alive.current) return;
        if (!o.ok) {
          setSaveFailed(fileId);
          return;
        }
        await poll(id);
        return;
      }
      setParse((old) => new Map([...old, [fileId, pendingOf(fileId)]]));
      const s = await startParse(api, id, [{ fileId, accountId }]);
      if (!alive.current || batchId.current !== id) return;
      if (!s.ok) {
        setSaveFailed(fileId);
        await poll(id);
        return;
      }
      await poll(id);
    },
    [api, parse, poll, refusals],
  );

  /**
   * BUD-21@PoC FR 2, AC 2; IMP-08@PoC FR 17: the answer for a file that looks like a history file. «Вивести правила» —
   * the server moves the stored original into a history batch of its own and the file leaves this batch; «імпортувати як
   * виписку» — the file is parsed again with `asStatement`, so the columns of the person's own analysis are not read.
   */
  const answerHistory = useCallback(
    async (fileId: string, answer: "rules" | "statement"): Promise<boolean> => {
      const id = batchId.current;
      if (!id) return false;
      setAnswerFailed(null);
      const fail = () => {
        setAnswerFailed(fileId);
        return false;
      };
      if (answer === "statement") {
        const accountId = parse.get(fileId)?.accountId ?? undefined;
        const s = await startParse(api, id, [
          { fileId, ...(accountId ? { accountId } : {}), asStatement: true },
        ]);
        if (!alive.current || batchId.current !== id) return false;
        if (!s.ok) return fail();
        setParse((old) => new Map([...old, [fileId, pendingOf(fileId)]]));
        await poll(id);
        return true;
      }
      const m = await moveToHistory(api, id, fileId);
      if (!alive.current || batchId.current !== id) return false;
      if (!m.ok) return fail();
      const own = files.find((f) => f.id === fileId);
      setMoved((old) => [
        ...old,
        {
          fileId,
          name: own?.fileName ?? m.data.batch.fileName,
          sizeBytes: own?.sizeBytes ?? m.data.batch.sizeBytes,
          rowCount: parse.get(fileId)?.rowCount ?? null,
          historyBatchId: m.data.batch.id,
        },
      ]);
      setFiles((old) => old.filter((f) => f.id !== fileId));
      setRefusals((old) => {
        const next = new Map(old);
        next.delete(fileId);
        return next;
      });
      return true;
    },
    [api, files, parse, poll],
  );

  /** «Скасувати»: the open batch closes without writing anything; a failure does not keep the user here. */
  const cancel = useCallback(async () => {
    const id = batchId.current;
    if (id) await cancelBatch(api, id);
  }, [api]);

  /** «Видалити чернетку» (IMP-01@main-flows FR 7): the unapplied batch goes with its originals. `false` when it stays. */
  const remove = useCallback(async (): Promise<boolean> => {
    const id = batchId.current;
    if (!id) return true;
    const o = await deleteBatch(api, id);
    return o.ok;
  }, [api]);

  const rows: FileRow[] = useMemo(
    () => rowsOf({ files, parse, refusals, locals, moved }),
    [files, parse, refusals, locals, moved],
  );

  return {
    accounts,
    reloadAccounts,
    refreshAccounts,
    batch,
    rows,
    parse,
    refreshFailed,
    retryResume,
    saveFailed,
    addFiles,
    retryUpload,
    dismiss,
    retryParse,
    choose,
    answerHistory,
    answerFailed,
    cancel,
    remove,
  };
}

/** The parse request of one file: with the account an account card put in, if any (FLW-17@PoC FR 3). */
function parseFor(fileId: string, accountId: string | null): { fileId: string; accountId?: string } {
  return accountId ? { fileId, accountId } : { fileId };
}

function pendingOf(fileId: string): FileParse {
  return {
    fileId,
    position: 0,
    state: "pending",
    refusal: null,
    recipe: null,
    accountId: null,
    engineVersion: "",
    rowCount: null,
    checks: null,
    history: null,
    previousFileId: null,
  };
}
