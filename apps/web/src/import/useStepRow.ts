import { useEffect, useState } from "react";
import type { MessageKey } from "@willowsum/i18n";
import { buildStepRow } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { importPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { loadBatch } from "./api.ts";
import { loadFileCategories } from "./categoriesApi.ts";

export type WizardStep = "files" | "accounts" | "categories" | "review" | "result";

const LABEL: Record<WizardStep, MessageKey> = {
  files: "import.step.files",
  accounts: "import.step.accounts",
  categories: "import.step.categories",
  review: "import.step.review",
  result: "import.step.result",
};

/**
 * CMP-14@main-flows «Крок, якого може не бути»: the row of the wizard's steps. «Категорії» (IMP-08@main-flows FR 5, FR 9)
 * is in it only for a file with the user's category column.
 */
export function stepRow(
  t: (key: MessageKey) => string,
  categories: boolean,
): { id: WizardStep; label: string }[] {
  return buildStepRow(
    (["files", "accounts", "categories", "review", "result"] as const).map((id) => ({
      id,
      label: t(LABEL[id]),
      exists: id !== "categories" || categories,
    })),
  );
}

/** The step before and after `id` in the row (`null` — none). */
export const neighbour = (
  row: readonly { id: WizardStep }[],
  id: WizardStep,
  by: -1 | 1,
): WizardStep | null => row[row.findIndex((r) => r.id === id) + by]?.id ?? null;

/** The address of a step of the batch. */
export const stepHref = (batchId: string, id: WizardStep): string => hrefFor(importPath(batchId, id));

/** The steps of the row as the stepper shows them: the earlier ones done and open, this one current, the later ones closed. */
export function stepperState(
  row: readonly { id: WizardStep; label: string }[],
  current: WizardStep,
): { label: string; state: "done" | "current" | "unavailable" }[] {
  const at = row.findIndex((r) => r.id === current);
  return row.map((r, i) => ({
    label: r.label,
    state: i < at ? "done" : i === at ? "current" : "unavailable",
  }));
}

/**
 * Whether one of the files has the user's category column — the server's `applicable` of the list of its categories. The
 * files are those given (the step «Файли» passes the parsed ones) or, without them, the batch's accepted files. A list that
 * cannot be read adds no step; the step «Категорії» itself shows that error.
 */
export function useHasCategories(batchId: string | null, fileIds?: readonly string[]): boolean {
  const api = useAuthApi();
  const [has, setHas] = useState(false);
  const key = fileIds ? fileIds.join(",") : null;
  useEffect(() => {
    if (!batchId) return;
    let live = true;
    void (async () => {
      let ids = key === null ? null : key.split(",").filter(Boolean);
      if (ids === null) {
        const b = await loadBatch(api, batchId);
        ids = b.ok ? b.data.fileList.filter((f) => f.status === "accepted").map((f) => f.id) : [];
      }
      const lists = await Promise.all(ids.map((id) => loadFileCategories(api, batchId, id)));
      if (live) setHas(lists.some((o) => o.ok && o.data.applicable));
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, key]);
  return has;
}
