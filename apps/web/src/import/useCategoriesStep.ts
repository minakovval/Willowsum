import { useCallback, useEffect, useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { useAuthApi } from "../auth/api.ts";
import { loadBatch } from "./api.ts";
import {
  loadCategoryTree,
  loadFileCategories,
  type CategoryTree,
  type FileCategories,
  type FileCategoryDecision,
} from "./categoriesApi.ts";
import { chunks, defaultsOf, MAX_DECISIONS } from "./categoriesModel.ts";
import { decide, type DecisionInput } from "./reviewApi.ts";
import { failureOf, type Failure } from "./useReviewStep.ts";
import { useReadAgainOnce } from "./readAgain.ts";
import { loadParse } from "./api.ts";

/** One file of the step: its name and the list the API gave. */
export interface Section {
  readonly fileId: string;
  readonly name: string;
  readonly list: FileCategories;
}

export type CategoriesView =
  | { readonly kind: "loading" }
  | { readonly kind: "missing" }
  | { readonly kind: "readAgain" }
  | { readonly kind: "error"; readonly failure: Failure }
  | { readonly kind: "ready"; readonly sections: readonly Section[]; readonly tree: CategoryTree };

/** What a row's picker chose (FR 10). */
export type Choice =
  | { readonly action: "map"; readonly categoryId: string }
  | { readonly action: "skip" }
  | {
      readonly action: "create";
      readonly name: string;
      readonly groupId: string | null;
      readonly newGroup: { readonly name: string; readonly type: "expense" | "income" } | null;
    };

type Read = Awaited<ReturnType<typeof loadSections>>;

/**
 * The files of the batch that have the user's category column (`applicable`), with their lists. `null` — the batch is not
 * there. A file whose list cannot be read is an error of the step.
 */
export async function loadSections(
  api: ReturnType<typeof useAuthApi>,
  batchId: string,
): Promise<
  | { readonly ok: true; readonly sections: readonly Section[] }
  | { readonly ok: false; readonly missing: boolean; readonly failure: Failure }
> {
  const b = await loadBatch(api, batchId);
  if (!b.ok)
    return { ok: false, missing: b.kind === "problem" && b.problem.status === 404, failure: failureOf(b) };
  const files = b.data.fileList.filter((f) => f.status === "accepted");
  const lists = await Promise.all(files.map((f) => loadFileCategories(api, batchId, f.id)));
  const sections: Section[] = [];
  for (const [i, o] of lists.entries()) {
    if (!o.ok) return { ok: false, missing: false, failure: failureOf(o) };
    if (o.data.applicable) sections.push({ fileId: files[i]!.id, name: files[i]!.fileName, list: o.data });
  }
  return { ok: true, sections };
}

/**
 * IMP-08@main-flows FR 9–11 (G15 part 2): the state of the step «Категорії». The lists come from the server; a row without
 * a decision gets what the system suggests and it is saved at once (decisions are the draft's: nothing is made before
 * «Застосувати», FR 10). Every answer is one request and the list is read again, so the duplicates, the counts and the
 * summary are always the server's.
 */
export function useCategoriesStep(batchId: string) {
  const api = useAuthApi();
  const t = useT();
  const hint = t("importCat.group.hint");
  const [view, setView] = useState<CategoriesView>({ kind: "loading" });
  const [saveFailed, setSaveFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [round, setRound] = useState(0);
  const alive = useRef(true);

  const refresh = useCallback(() => setRound((n) => n + 1), []);
  const chain = useReadAgainOnce(
    batchId,
    refresh,
    useCallback(() => setView({ kind: "readAgain" }), []),
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Sends decisions (up to 200 a request, in order) and says whether all were taken. */
  const send = useCallback(
    async (decisions: readonly DecisionInput[]): Promise<boolean> => {
      for (const part of chunks(decisions, MAX_DECISIONS)) {
        const o = await decide(api, batchId, part);
        if (!o.ok) return false;
      }
      if (decisions.length > 0) chain.saved();
      return true;
    },
    [api, batchId, chain],
  );

  /** FR 10: what the system suggests is the decision of a row that has none, saved before the list is shown. */
  const fill = useCallback(
    async (first: Read): Promise<Read & { saved: boolean }> => {
      if (!first.ok) return { ...first, saved: true };
      const defaults = first.sections.flatMap((s) => defaultsOf(s.fileId, s.list, hint));
      if (defaults.length === 0) return { ...first, saved: true };
      if (!(await send(defaults))) return { ...first, saved: false };
      return { ...(await loadSections(api, batchId)), saved: true };
    },
    [api, batchId, hint, send],
  );

  useEffect(() => {
    let live = true;
    void (async () => {
      // ENG-08@engine FR 16: asked before any default is saved.
      const parse = await loadParse(api, batchId);
      if (!live) return;
      if (parse.ok && parse.data.files.some((f) => f.readAgain)) return setView({ kind: "readAgain" });
      if (!parse.ok && parse.kind === "problem" && parse.problem.code === "MODULE_UNAVAILABLE")
        return setView({ kind: "error", failure: failureOf(parse) });
      const tree = await loadCategoryTree(api);
      const read = await fill(await loadSections(api, batchId));
      if (!live || chain.shut.current) return;
      if (!read.ok) {
        setView(read.missing ? { kind: "missing" } : { kind: "error", failure: read.failure });
        return;
      }
      if (!tree.ok) {
        setView({ kind: "error", failure: failureOf(tree) });
        return;
      }
      setSaveFailed(!read.saved);
      setView({ kind: "ready", sections: read.sections, tree: tree.data });
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, chain, fill, round]);

  /** Saves answers and reads the lists again. */
  const answer = useCallback(
    async (decisions: readonly DecisionInput[]) => {
      setBusy(true);
      const saved = await send(decisions);
      if (!alive.current) return;
      const read = await fill(await loadSections(api, batchId));
      if (!alive.current) return;
      setBusy(false);
      setSaveFailed(!saved || (read.ok && !read.saved));
      if (read.ok)
        setView((v) => (v.kind === "ready" ? { kind: "ready", sections: read.sections, tree: v.tree } : v));
    },
    [api, batchId, fill, send],
  );

  const choose = useCallback(
    (fileId: string, label: string, choice: Choice) => {
      const base = { kind: "file-category", fileId, value: label } as const;
      const d: FileCategoryDecision =
        choice.action === "skip"
          ? { ...base, action: "skip" }
          : choice.action === "map"
            ? { ...base, action: "map", categoryId: choice.categoryId }
            : {
                ...base,
                action: "create",
                name: choice.name,
                ...(choice.groupId !== null
                  ? { groupId: choice.groupId }
                  : { newGroup: choice.newGroup ?? { name: hint, type: "expense" as const } }),
              };
      return answer([d]);
    },
    [answer, hint],
  );

  /** «Імпортувати без категорій» (`none`) and «Повернути перенесення» (`carry`) for the files. */
  const setMode = useCallback(
    (fileIds: readonly string[], mode: "carry" | "none") =>
      answer(fileIds.map((fileId) => ({ kind: "file-categories", fileId, mode }) as const)),
    [answer],
  );

  return {
    view,
    refresh,
    saveFailed,
    busy,
    choose,
    setMode,
    reload: () => {
      chain.reset();
      setView({ kind: "loading" });
      setRound((n) => n + 1);
    },
  };
}
