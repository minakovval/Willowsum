import { useCallback, useEffect, useRef, useState } from "react";
import { useAuthApi } from "../auth/api.ts";
import { errorFileUrl, linkErrorFile, loadHistory } from "../importHistory/historyApi.ts";
import { loadBatch } from "./api.ts";

/**
 * FLW-10@PoC AC2, IMP-14@PoC FR 3: «Завантажити файл помилок» on the step «Результат», after «Застосувати» only (the
 * review step has no error file: owner decision 2026-12-03, answer «1. а»). Which files have error rows is the history
 * record's `errorRows` (`GET /v1/import/history`, newest first — the batch just applied is on its first page). When the
 * record cannot be read, every accepted file of the batch gets the button and the server says whether it has error rows
 * (`NOT_FOUND`, as in the history). The file opens through its signed link (15 minutes) in the interface language.
 */
export interface ErrorFile {
  readonly fileId: string;
  readonly name: string;
  /** Rows of the file in its error file; `null` — not known (the history record could not be read). */
  readonly rows: number | null;
}

export type ErrorNote = { readonly kind: "none" | "failed"; readonly name: string } | null;

/** How many history pages are read to find the batch's record (20 records each). */
const PAGES = 3;

type Api = ReturnType<typeof useAuthApi>;

export async function errorFilesOf(api: Api, batchId: string): Promise<readonly ErrorFile[]> {
  let cursor: string | undefined;
  for (let page = 0; page < PAGES; page++) {
    const o = await loadHistory(api, cursor).catch(() => null);
    if (!o?.ok) break;
    const record = o.data.items.find((r) => r.batch.id === batchId);
    if (record)
      return record.files
        .filter((f) => f.errorRows > 0)
        .map((f) => ({ fileId: f.fileId, name: f.fileName, rows: f.errorRows }));
    cursor = o.data.nextCursor ?? undefined;
    if (!cursor) break;
  }
  const b = await loadBatch(api, batchId).catch(() => null);
  if (!b?.ok) return [];
  return b.data.fileList
    .filter((f) => f.status === "accepted")
    .map((f) => ({ fileId: f.id, name: f.fileName, rows: null }));
}

export type ErrorFiles = ReturnType<typeof useErrorFiles>;

export function useErrorFiles(batchId: string, locale: string, enabled: boolean) {
  const api = useAuthApi();
  const [files, setFiles] = useState<readonly ErrorFile[]>([]);
  const [opening, setOpening] = useState<string | null>(null);
  const [note, setNote] = useState<ErrorNote>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    void errorFilesOf(api, batchId).then((f) => {
      if (live) setFiles(f);
    });
    return () => {
      live = false;
    };
  }, [api, batchId, enabled]);

  const open = useCallback(
    async (file: ErrorFile) => {
      setOpening(file.fileId);
      setNote(null);
      const link = await linkErrorFile(api, batchId, file.fileId).catch(() => null);
      if (!alive.current) return;
      setOpening(null);
      if (link?.ok) window.open(errorFileUrl(link.data.token, locale), "_blank", "noopener");
      else
        setNote({
          kind:
            link && !link.ok && link.kind === "problem" && link.problem.status === 404 ? "none" : "failed",
          name: file.name,
        });
    },
    [api, batchId, locale],
  );

  return { files, opening, note, open };
}
