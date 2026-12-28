import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { loadBatch, loadParse } from "../import/api.ts";
import { loadReading, type Reading } from "../import/engine/readingApi.ts";
import { linkOriginal, originalUrl } from "../importHistory/historyApi.ts";
import {
  decodeBytes,
  detectDelimiter,
  emptyRecipe,
  parseDelimited,
  type Recipe,
  type RecipeProblem,
} from "./recipeModel.ts";
import {
  loadLiveRows,
  loadTable,
  loadTemplate,
  TABLE_ROWS,
  type Failed,
  type FormatSignature,
  type LiveRows,
} from "./rulesApi.ts";

/** IMP-09 FR 2, EC1: only XLSX and XLS have the server's window; CSV and TSV are read from the original in the browser. */
const SPREADSHEET = new Set(["xlsx", "xls"]);
/** A text file's table is read whole in the browser, to the most rows a file has (IMP-01 FR 13). */
const MAX_TEXT_ROWS = 20_000;
/** A change of a rule shows its effect after this pause, so typing a number does not send a request per key. */
const LIVE_DELAY_MS = 300;

export const settled = <T>(request: Promise<Outcome<T>>): Promise<Outcome<T>> =>
  request.catch((): Outcome<T> => ({ ok: false, kind: "network" }));

export type Loaded<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly failed: Failed }
  | { readonly kind: "ready"; readonly data: T };

/**
 * The answer of `run`, kept with the `run` that asked for it: a new `run` (its inputs changed) has no answer yet, and the
 * previous one stays in `last` meanwhile. `run` gets `alive()` — false once a newer one has started. `null` — nothing to ask.
 */
function useRequest<R>(run: ((alive: () => boolean) => Promise<R>) | null): {
  value: R | null;
  last: R | null;
} {
  const [done, setDone] = useState<{ run: unknown; value: R } | null>(null);
  useEffect(() => {
    if (run === null) return;
    let live = true;
    void run(() => live).then((value) => {
      if (live) setDone({ run, value });
    });
    return () => {
      live = false;
    };
  }, [run]);
  return { value: done !== null && done.run === run ? done.value : null, last: done?.value ?? null };
}

export interface FileContext {
  readonly name: string;
  readonly accountId: string | null;
  readonly spreadsheet: boolean;
  /** The template the file was read with, and whether its format is no longer the file's (FR 9). */
  readonly templateId: string | null;
  readonly formatChanged: boolean;
  readonly initial: Recipe;
  /**
   * FR 8, AC5: the signature of the file's format as the server's parse found it, sent with «Зберегти як шаблон» so the
   * next file of the format gets the template; null — no format known (no header, or an older server).
   */
  readonly signature: FormatSignature | null;
  /** ENG-06@engine FR 8: the columns of a file the new engine read; null — read the old way, nothing is asked. */
  readonly engine: Reading["tables"] | null;
}

const lost = (): Failed => ({ ok: false, kind: "network" });

/** The file the editor opens: its name, account, the template it was read with (`templateId` of the address wins). */
export function useFileContext(batchId: string, fileId: string, templateId: string | null) {
  const api = useAuthApi();
  const [round, setRound] = useState(0);
  const run = useCallback(async (): Promise<Loaded<FileContext>> => {
    const [batch, parse] = await Promise.all([
      settled(loadBatch(api, batchId)),
      settled(loadParse(api, batchId)),
    ]);
    if (!batch.ok) return { kind: "error", failed: batch };
    if (!parse.ok) return { kind: "error", failed: parse };
    const entry = batch.data.fileList.find((f) => f.id === fileId);
    const file = parse.data.files.find((f) => f.fileId === fileId);
    if (!entry || !file) return { kind: "error", failed: lost() };
    const id = templateId ?? file.recipe?.id ?? file.changedFormat?.recipeId ?? null;
    let initial: Recipe = emptyRecipe();
    if (id) {
      const tpl = await settled(loadTemplate(api, id));
      if (!tpl.ok) return { kind: "error", failed: tpl };
      initial = tpl.data.recipe as Recipe;
    }
    // The open `checks` of the parse name the engine only for a file it read.
    let engine: Reading["tables"] | null = null;
    if ((file.checks as { engine?: unknown } | null | undefined)?.engine) {
      const read = await settled(loadReading(api, batchId, fileId));
      if (!read.ok) return { kind: "error", failed: read };
      engine = read.data.reading?.tables ?? null;
    }
    return {
      kind: "ready",
      data: {
        engine,
        name: entry.fileName,
        accountId: file.accountId,
        spreadsheet: SPREADSHEET.has(entry.format ?? ""),
        templateId: id,
        formatChanged: file.recipe?.format === "changed" || Boolean(file.changedFormat),
        initial,
        signature: file.format?.signature ?? null,
      },
    };
    // `round` is a retry: a new `run` asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, batchId, fileId, templateId, round]);
  const { value } = useRequest(run);
  return {
    state: value ?? ({ kind: "loading" } as Loaded<FileContext>),
    retry: () => setRound((n) => n + 1),
  };
}

export interface Grid {
  readonly rows: readonly { row: number; cells: readonly string[] }[];
  readonly width: number;
  /** Columns shown: the table's width, at most 64 (FR 2). */
  readonly columns: number;
  readonly totalRows: number | null;
  readonly sheets: readonly string[];
  readonly sheet: string | null;
  readonly from: number;
}
type GridState = Loaded<Grid> | { readonly kind: "missing" };

/**
 * The raw table above the settings (FR 2, FR 12): a window of the spreadsheet from the server, or the text file's table
 * read from its original in the browser. `from` is the first row of the window; the recipe's sheet, encoding, delimiter
 * and quote reshape it at once. A missing part (404, EC2) is its own state.
 */
export function useRawTable(batchId: string, fileId: string, spreadsheet: boolean, recipe: Recipe) {
  const api = useAuthApi();
  const [from, setFrom] = useState(1);
  const [round, setRound] = useState(0);
  const sheet = recipe.file?.sheet;

  const window_ = useCallback(async (): Promise<GridState> => {
    const o = await settled(loadTable(api, batchId, fileId, from, sheet));
    if (o.ok)
      return {
        kind: "ready",
        data: {
          rows: o.data.rows,
          width: o.data.width,
          columns: o.data.columns,
          totalRows: o.data.totalRows,
          sheets: o.data.sheets,
          sheet: o.data.sheet,
          from: o.data.from,
        },
      };
    if (o.kind === "problem" && o.problem.status === 404) return { kind: "missing" };
    return { kind: "error", failed: o };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, batchId, fileId, from, sheet, round]);
  const server = useRequest(spreadsheet ? window_ : null).value;

  const original = useCallback(async (): Promise<Loaded<Uint8Array>> => {
    const link = await settled(linkOriginal(api, batchId, fileId));
    if (!link.ok) return { kind: "error", failed: link };
    try {
      const res = await fetch(originalUrl(link.data.token), { credentials: "same-origin" });
      if (!res.ok) return { kind: "error", failed: lost() };
      return { kind: "ready", data: new Uint8Array(await res.arrayBuffer()) };
    } catch {
      return { kind: "error", failed: lost() };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, batchId, fileId, round]);
  const bytes = useRequest(spreadsheet ? null : original).value;

  const encoding = recipe.file?.encoding;
  const delimiterSet = recipe.file?.delimiter;
  const quote = recipe.file?.quote ?? '"';
  const text = useMemo(() => {
    if (bytes === null || bytes.kind !== "ready") return null;
    const decoded = decodeBytes(bytes.data, encoding);
    const delimiter = delimiterSet && delimiterSet !== "auto" ? delimiterSet : detectDelimiter(decoded);
    return parseDelimited(decoded, delimiter, quote, MAX_TEXT_ROWS);
  }, [bytes, encoding, delimiterSet, quote]);

  let grid: GridState;
  if (spreadsheet) grid = server ?? { kind: "loading" };
  else if (bytes === null) grid = { kind: "loading" };
  else if (bytes.kind !== "ready") grid = bytes;
  else if (text === null) grid = { kind: "loading" };
  else
    grid = {
      kind: "ready",
      data: {
        rows: text.rows
          .slice(from - 1, from - 1 + TABLE_ROWS)
          .map((cells, i) => ({ row: from + i, cells: cells.slice(0, 64) })),
        width: text.width,
        columns: Math.min(text.width, 64),
        totalRows: text.rows.length,
        sheets: [],
        sheet: null,
        from,
      },
    };
  return { grid, from, setFrom, retry: () => setRound((n) => n + 1) };
}

export type Live =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly failed: Failed }
  | { readonly kind: "invalid"; readonly problems: readonly RecipeProblem[] }
  | { readonly kind: "ready"; readonly data: LiveRows };

/**
 * FR 6, FR 10: the live preview of the unsaved recipe, a moment after the last change. A refused recipe gives its errors by
 * code and path. While the next answer is awaited the last rows stay on screen (a skeleton only before the first).
 */
export function useLivePreview(batchId: string, fileId: string, recipe: Recipe) {
  const api = useAuthApi();
  const [round, setRound] = useState(0);
  const key = JSON.stringify(recipe);
  const hasColumns = (recipe.columns?.length ?? 0) > 0;
  const run = useCallback(
    async (alive: () => boolean): Promise<Live> => {
      await new Promise((r) => window.setTimeout(r, LIVE_DELAY_MS));
      if (!alive()) return { kind: "loading" };
      const o = await settled(loadLiveRows(api, batchId, fileId, JSON.parse(key) as Recipe, 1));
      if (o.ok) return { kind: "ready", data: o.data };
      if (o.kind === "problem" && o.problem.code === "RECIPE_INVALID")
        return { kind: "invalid", problems: o.problem.recipeErrors ?? [] };
      return { kind: "error", failed: o };
    },
    // `round` is a retry: a new `run` asks again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [api, batchId, fileId, key, round],
  );
  // IMP-06@main-flows FR 1: the reading is asked also for a recipe without roles — the engine's own roles are what the
  // person sees and changes; the result table waits for a role of the person's.
  const { value, last } = useRequest(run);
  const shown: Live = value ?? (last !== null && last.kind === "ready" ? last : { kind: "loading" });
  const state: Live = hasColumns ? shown : { kind: "idle" };
  const ready = value?.kind === "ready" ? value : last?.kind === "ready" ? last : null;
  return { state, reading: ready === null ? null : ready.data, retry: () => setRound((n) => n + 1) };
}
