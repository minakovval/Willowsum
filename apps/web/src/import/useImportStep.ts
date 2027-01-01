import { shortFileName } from "@willowsum/domain-kernel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import {
  cancelBatch,
  deleteBatch,
  createBatch,
  loadActiveAccounts,
  loadBatch,
  loadParse,
  MAX_FILES,
  MAX_FILE_BYTES,
  problemRejection,
  removeFile,
  startParse,
  uploadFiles,
  type AccountItem,
  type BatchDetail,
  type FileParse,
} from "./api.ts";
import { draftPath, openDraft, sha256Hex } from "./draft.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { rowsOf, type FileRow, type Local } from "./model.ts";
import { replaceRoute } from "../routing/origin.ts";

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
  /** `written`: the draft was applied (rolled back too) or is being applied — transactions are in the books. */
  | { readonly kind: "ready"; readonly written?: boolean }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly supportId: string | undefined };

/** The draft was closed or removed by the request, or was gone before it. */
const gone = (o: Outcome<unknown>): boolean =>
  o.ok || (o.kind === "problem" && o.problem.code === "NOT_FOUND");

/**
 * The keys of the sent files that have no row of their name among the rows the upload added. A file is taken off the
 * screen only for a row of its own name: a ZIP or a renamed file makes rows that cannot be told apart.
 */
function withoutRow(
  sent: readonly Local[],
  files: BatchDetail["fileList"],
  known: ReadonlySet<string>,
): ReadonlySet<string> {
  const names = files.filter((f) => !known.has(f.id)).map((f) => asKept(f.fileName));
  const out = new Set<string>();
  for (const l of sent) {
    const at = names.indexOf(asKept(l.name));
    if (at < 0) out.add(l.key);
    else names.splice(at, 1);
  }
  return out;
}

/** A file's name as the server answers it: no full account or card number (ENG-05@engine AC 15). */
const asKept = (name: string): string => shortFileName(name.normalize("NFC"));

const supportOf = (o: Failure): string | undefined => (o.kind === "problem" ? o.supportId : undefined);
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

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
  const [locals, setLocals] = useState<readonly Local[]>([]);
  const [refreshFailed, setRefreshFailed] = useState(false);
  /** IMP-08@main-flows FR 4: the file whose answer about the categories could not be saved. */
  const [answerFailed, setAnswerFailed] = useState<string | null>(null);

  const batchId = useRef<string | null>(null);
  const alive = useRef(true);
  const polling = useRef(0);
  /** The uploads and reopenings whose parse request is still on its way. */
  const starting = useRef(0);
  const keys = useRef(0);
  /** The ids of the batch's rows the step holds: what an upload added is told from them. */
  const known = useRef<ReadonlySet<string>>(new Set());
  known.current = new Set(files.map((f) => f.id));
  /**
   * FLW-17@PoC FR 3, FR 4: the account an account card put in — only one of the space's active accounts. Every file of
   * the step is parsed for it; a file that shows another account is the «Перевірка» question (IMP-08@main-flows FR 12).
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
   * Reads the parse until no file is pending. A never-read file with no request on its way (the request failed) is not
   * waited for: nothing would read it, so the step shows its error and its retry asks again.
   */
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
        const stuck = starting.current === 0 ? p.data.files.filter(neverRead).length : 0;
        setRefreshFailed(stuck > 0);
        setParse(new Map(p.data.files.map((f) => [f.fileId, f])));
        if (p.data.progress.pending === stuck) break;
        await sleep(POLLING.ms);
        if (!current()) return;
      }
    },
    [api],
  );

  /**
   * A batch opened by its address (or a retry): its files, then the parse — started for the files nobody started it
   * for: all of an «uploaded» batch, else the accepted ones of a draft that were never read (IMP-01@main-flows FR 11).
   */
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
      const written = b.data.applying || b.data.state === "applied" || b.data.state === "rolled-back";
      setBatch({ kind: "ready", written });
      const accepted = b.data.fileList.filter((f) => f.status === "accepted");
      if (accepted.length === 0) return;
      let wanted: readonly string[] = [];
      if (b.data.state === "uploaded") wanted = accepted.map((f) => f.id);
      else if (READ_DRAFT.has(b.data.state)) {
        const p = await loadParse(api, id);
        if (!alive.current || batchId.current !== id) return;
        if (!p.ok) {
          setRefreshFailed(true);
          return;
        }
        setParse(new Map(p.data.files.map((f) => [f.fileId, f])));
        wanted = p.data.files.filter(neverRead).map((f) => f.fileId);
      }
      if (wanted.length > 0) {
        starting.current++;
        const s = await startParse(
          api,
          id,
          wanted.map((fileId) => parseFor(fileId, preset.current)),
        );
        starting.current--;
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

  /** Uploads the files and asks for their parse; the batch to read the parse of, or `null`. */
  const deliver = useCallback(
    async (sending: readonly Local[]): Promise<string | null> => {
      const sent = new Set(sending.map((l) => l.key));
      const mark = (phase: "network" | "rejected", code: string | null) =>
        setLocals((all) => all.map((l) => (sent.has(l.key) ? { ...l, phase, code, message: null } : l)));
      setLocals((all) => all.map((l) => (sent.has(l.key) ? { ...l, phase: "uploading", code: null } : l)));
      let id = batchId.current;
      if (!id) {
        const c = await createBatch(api);
        if (!alive.current) return null;
        if (!c.ok && c.kind === "problem" && c.problem.code === "IMPORT_DRAFT_EXISTS") {
          // IMP-01@main-flows FR 9: the space has a draft — the same file again opens it (its 30 days start again),
          // and so does any other file: there is one draft per space and it is the user's own.
          const hashes = await Promise.all(sending.flatMap((l) => (l.file ? [sha256Hex(l.file)] : [])));
          const d = await openDraft(api, hashes);
          if (!alive.current) return null;
          if (d.ok) {
            replaceRoute(hrefFor(draftPath(d.data.draft.batch.id, d.data.draft.step)));
            return null;
          }
        }
        if (!c.ok) {
          mark(
            c.kind === "network" ? "network" : "rejected",
            c.kind === "problem" ? (c.problem.code ?? null) : null,
          );
          return null;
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
      if (!alive.current || batchId.current !== id) return null;
      if (!up.ok) {
        // Every file was refused: the server keeps them as refused rows of the batch, so those rows are shown — «Прибрати
        // файл» then takes each out of the draft too, not from the screen only (IMP-01@main-flows FR 10).
        // The first reason comes as a problem with the rejection's code (IMP-01 FR 6).
        const reason = problemRejection(up)?.code;
        if (reason) {
          const b = await loadBatch(api, id);
          if (!alive.current || batchId.current !== id) return null;
          if (b.ok) {
            const unkept = withoutRow(sending, b.data.fileList, known.current);
            // A full batch made no row for them; the server makes none past its 50 files.
            const code = b.data.fileList.length >= MAX_FILES ? "BATCH_TOO_MANY_FILES" : reason;
            setFiles(b.data.fileList);
            setLocals((all) =>
              all.flatMap((l) => {
                if (!sent.has(l.key)) return [l];
                return unkept.has(l.key) ? [{ ...l, phase: "rejected" as const, code, message: null }] : [];
              }),
            );
            return null;
          }
          // The rows could not be read: «Прибрати файл» reads them first.
          setLocals((all) => all.map((l) => (sent.has(l.key) ? { ...l, unread: true } : l)));
        }
        mark(
          up.kind === "network" ? "network" : "rejected",
          reason ?? (up.kind === "problem" ? (up.problem.code ?? null) : null),
        );
        return null;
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
      if (!alive.current || batchId.current !== id) return null;
      if (b.ok) setFiles(b.data.fileList);
      const accepted = up.data.files.filter((f) => f.status === "accepted");
      if (accepted.length === 0) return null;
      const s = await startParse(
        api,
        id,
        accepted.map((f) => parseFor(f.id, preset.current)),
      );
      if (!alive.current || batchId.current !== id) return null;
      if (!s.ok) {
        setRefreshFailed(true);
        return null;
      }
      setParse((old) => new Map([...old, ...accepted.map((f) => [f.id, pendingOf(f.id)] as const)]));
      return id;
    },
    [api, openBatch],
  );

  const send = useCallback(
    async (sending: readonly Local[]) => {
      starting.current++;
      let id: string | null;
      try {
        id = await deliver(sending);
      } finally {
        starting.current--;
      }
      if (id) await poll(id);
    },
    [deliver, poll],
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

  /**
   * IMP-08@main-flows FR 4: the one question of a card — a bank statement with a column of categories: «категорії банку»
   * (`asStatement`, the columns of the person's own analysis are not read) or «ваш розбір» (they are). The file is
   * parsed again with the answer; the answer can be changed until «Застосувати».
   */
  const answerCategories = useCallback(
    async (fileId: string, answer: "bank" | "user"): Promise<boolean> => {
      const id = batchId.current;
      if (!id) return false;
      setAnswerFailed(null);
      const accountId = parse.get(fileId)?.accountId ?? undefined;
      const s = await startParse(api, id, [
        { fileId, ...(accountId ? { accountId } : {}), asStatement: answer === "bank" },
      ]);
      if (!alive.current || batchId.current !== id) return false;
      if (!s.ok) {
        setAnswerFailed(fileId);
        return false;
      }
      setParse((old) => new Map([...old, [fileId, pendingOf(fileId)]]));
      await poll(id);
      return true;
    },
    [api, parse, poll],
  );

  /** «Видалити чернетку» (IMP-01@main-flows FR 7): the unapplied batch goes with its originals. `false` when it stays. */
  const remove = useCallback(async (): Promise<boolean> => {
    const id = batchId.current;
    if (!id) return true;
    return gone(await deleteBatch(api, id));
  }, [api]);

  const rows: FileRow[] = useMemo(() => rowsOf({ files, parse, locals }), [files, parse, locals]);

  /** The held batch is closed: the next upload makes a new one. */
  const forget = useCallback(() => {
    batchId.current = null;
    polling.current++;
    setBatch({ kind: "none" });
    setFiles([]);
    setParse(new Map());
    setRefreshFailed(false);
  }, []);

  /**
   * «Почати заново» (IMP-01@main-flows FR 7): the open batch closes without writing anything and the step is empty
   * again. `false` when it stays open. The server refuses to close a closed batch, so a press after a lost answer
   * reads the batch: «скасовано» is done.
   */
  const cancel = useCallback(async (): Promise<boolean> => {
    const id = batchId.current;
    if (id) {
      const answer = await cancelBatch(api, id);
      if (!gone(answer)) {
        if (answer.ok || answer.kind !== "problem" || answer.problem.code !== "BATCH_STATE_CONFLICT")
          return false;
        const now = await loadBatch(api, id);
        if (now.ok ? now.data.state !== "cancelled" : !gone(now)) return false;
      }
    }
    // The address opened another batch meanwhile: its rows stay.
    if (batchId.current !== id) return true;
    forget();
    setLocals([]);
    return true;
  }, [api, forget]);

  /**
   * IMP-01@main-flows FR 10: «Прибрати файл». A row the server does not know goes from the screen only. A file of the
   * batch goes on the server; its row is taken out and the other rows stay as they are (no new read, no new poll).
   * `emptied`: the batch is closed and the step is empty again. `reread`: the press only brought the server's rows of an
   * upload whose rows could not be read — nothing is removed; `reread` is the server's row of that name, or `""`.
   */
  const removeRow = useCallback(
    async (row: FileRow): Promise<"removed" | "emptied" | "failed" | { readonly reread: string }> => {
      const id = batchId.current;
      const fileId = row.fileId;
      if (id && fileId === null && locals.find((l) => l.key === row.key)?.unread) {
        const b = await loadBatch(api, id);
        if (!alive.current || batchId.current !== id) return "removed";
        if (!b.ok && !(b.kind === "problem" && b.problem.code === "NOT_FOUND")) return "failed";
        if (b.ok) {
          // The server's rows take the place of the unread ones of their names. The person presses again on the row
          // they see: this press removes nothing.
          const unread = locals.filter((l) => l.unread);
          const unkept = withoutRow(unread, b.data.fileList, known.current);
          setFiles(b.data.fileList);
          setLocals((all) =>
            all.flatMap((l) => {
              if (!l.unread) return [l];
              return unkept.has(l.key) ? [{ ...l, unread: false }] : [];
            }),
          );
          const same = b.data.fileList.find(
            (f) => !known.current.has(f.id) && asKept(f.fileName) === asKept(row.name),
          );
          return { reread: unkept.has(row.key) ? row.key : (same?.id ?? "") };
        }
      }
      if (fileId === null) {
        if (!id || rows.length > 1) {
          dismiss(row.key);
          return "removed";
        }
        // Every file of an upload was refused: a batch left «не вдалося розібрати» still takes files, but with its last
        // row gone it holds nothing, so it closes. The row goes only once that is known to have worked.
        const b = await loadBatch(api, id);
        if (!alive.current || batchId.current !== id) return "removed";
        const missing = !b.ok && b.kind === "problem" && b.problem.code === "NOT_FOUND";
        if (!b.ok && !missing) return "failed";
        if (b.ok && b.data.state === "failed") {
          const c = await cancelBatch(api, id);
          if (!alive.current || batchId.current !== id) return "removed";
          if (!c.ok) return "failed";
        }
        dismiss(row.key);
        if (b.ok && b.data.state !== "failed" && b.data.state !== "cancelled") return "removed";
        forget();
        return "emptied";
      }
      if (!id) return "failed";
      const takeOut = () => {
        setFiles((all) => all.filter((f) => f.id !== fileId));
        setParse((old) => new Map([...old].filter(([key]) => key !== fileId)));
      };
      const o = await removeFile(api, id, fileId);
      if (!alive.current || batchId.current !== id) return "removed";
      let state: string;
      if (o.ok) state = o.data.state;
      else {
        if (o.kind !== "problem" || o.problem.code !== "NOT_FOUND") return "failed";
        // Already gone (another tab): what is left of the batch is read again, or the batch itself is gone.
        const b = await loadBatch(api, id);
        if (!alive.current || batchId.current !== id) return "removed";
        if (!b.ok && !(b.kind === "problem" && b.problem.code === "NOT_FOUND")) return "failed";
        if (b.ok) setFiles(b.data.fileList);
        state = b.ok ? b.data.state : "cancelled";
      }
      if (state === "cancelled") {
        forget();
        return "emptied";
      }
      takeOut();
      return "removed";
    },
    [api, dismiss, forget, locals, rows.length],
  );

  return {
    accounts,
    reloadAccounts,
    batch,
    rows,
    parse,
    refreshFailed,
    retryResume,
    addFiles,
    retryUpload,
    dismiss,
    retryParse,
    answerCategories,
    answerFailed,
    cancel,
    remove,
    removeRow,
  };
}

/** The states of a draft in which some files may be read already. */
const READ_DRAFT: ReadonlySet<string> = new Set(["processing", "parsed", "needs-review", "failed"]);

/** An accepted file with no parse at all: the server shows it pending, and no engine has touched it. */
const neverRead = (f: FileParse): boolean => f.state === "pending" && f.engineVersion === "";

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
