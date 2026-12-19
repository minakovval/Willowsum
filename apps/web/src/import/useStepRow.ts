import { useEffect, useMemo, useState } from "react";
import type { MessageKey } from "@willowsum/i18n";
import { buildStepRow, diffStepRow, finishBlocked, type StepperStep } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { importPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { loadBatch } from "./api.ts";
import { loadAccountRows } from "./accountsApi.ts";
import { rowId } from "./accountsModel.ts";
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
function useCategoriesKnown(
  batchId: string | null,
  fileIds?: readonly string[],
): { has: boolean; settled: boolean } {
  const api = useAuthApi();
  const [known, setKnown] = useState({ has: false, settled: false });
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
      if (live) setKnown({ has: lists.some((o) => o.ok && o.data.applicable), settled: ids.length > 0 });
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, key]);
  return known;
}

export function useHasCategories(batchId: string | null, fileIds?: readonly string[]): boolean {
  return useCategoriesKnown(batchId, fileIds).has;
}

// ——— IMP-08@main-flows AC 26 (#1793): the «!» on a step the row gained, and «Застосувати» blocked until it is opened ———

const ROW_KEY = (batchId: string) => `ws.import.row.${batchId}`;

interface RowMemory {
  /** The row as the last step after «Файли» showed it. */
  readonly ids: readonly string[];
  /** The row gained «Категорії» since, and that step has not been opened. */
  readonly fresh: boolean;
  /** IMP-09@main-flows AC1: the account rows of the batch as «Рахунки» last showed them; later ones are «є нове». */
  readonly accounts?: readonly string[];
}

function readRow(batchId: string): RowMemory | null {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(ROW_KEY(batchId)) ?? "null");
    if (typeof v !== "object" || v === null) return null;
    const { ids, fresh, accounts } = v as { ids?: unknown; fresh?: unknown; accounts?: unknown };
    const known = Array.isArray(accounts) && accounts.every((x) => typeof x === "string");
    return Array.isArray(ids) && ids.every((x) => typeof x === "string") && typeof fresh === "boolean"
      ? { ids: ids as string[], fresh, ...(known ? { accounts: accounts as string[] } : {}) }
      : null;
  } catch {
    return null;
  }
}

function writeRow(batchId: string, memory: RowMemory): void {
  try {
    window.localStorage.setItem(ROW_KEY(batchId), JSON.stringify(memory));
  } catch {
    /* storage is off: the row is then not remembered, and no marker is shown */
  }
}

/** The account rows of the batch (their ids); `null` while unknown or when the list cannot be read (the step shows that error). */
function useAccountRowIds(batchId: string | null): string[] | null {
  const api = useAuthApi();
  const [ids, setIds] = useState<string[] | null>(null);
  useEffect(() => {
    if (!batchId) return;
    let live = true;
    void loadAccountRows(api, batchId).then((o) => {
      if (live) setIds(o.ok ? o.data.accounts.map(rowId) : null);
    });
    return () => {
      live = false;
    };
  }, [api, batchId]);
  return ids;
}

/**
 * The row of a step of the wizard with CMP-14@main-flows «Повернення на ранній крок» (IMP-08@main-flows AC 26): the row is
 * remembered on this device from the steps after «Файли»; when the row then gains «Категорії», that step is marked «!» («є нове») and `blocked` is true — «Застосувати» waits — until «Категорії» is
 * opened. A row that has no such step, or had it from the start, is never marked.
 */
export function useWizardRow(
  t: (key: MessageKey) => string,
  batchId: string | null,
  current: WizardStep,
  fileIds?: readonly string[],
): { row: { id: WizardStep; label: string }[]; steps: StepperStep[]; blocked: boolean } {
  const { has, settled } = useCategoriesKnown(batchId, fileIds);
  const accountIds = useAccountRowIds(batchId);
  const row = useMemo(() => stepRow(t, has), [t, has]);
  const key = row.map((r) => r.id).join(",");
  // The first pass over «Файли» builds the row (files are still being added): it is remembered from the later steps, and
  // on «Файли» only once it is remembered, that is after a return.
  const before = batchId && settled ? readRow(batchId) : null;
  const ids = key.split(",");
  const next =
    batchId === null || !settled || (current === "files" && !before)
      ? null
      : current === "categories" || !ids.includes("categories")
        ? false
        : (before?.fresh ?? false) ||
          (before !== null && diffStepRow(before.ids, ids).added.includes("categories"));
  const fresh = next ?? (batchId ? (readRow(batchId)?.fresh ?? false) : false);
  // IMP-09@main-flows AC1: a re-read that brings account rows «Рахунки» has not shown marks that step the same way.
  const seen = before?.accounts;
  const freshAccounts =
    accountIds !== null &&
    current !== "accounts" &&
    seen !== undefined &&
    accountIds.some((a) => !seen.includes(a));
  const nextSeen =
    batchId === null || !settled || accountIds === null || (current === "files" && !before)
      ? undefined
      : current === "accounts" || seen === undefined
        ? accountIds
        : seen;
  // While the account list is not read yet (or cannot be read), what «Рахунки» showed stays remembered: a write of the
  // row then must not drop it, or the account rows a re-read brought would count as shown.
  const keptSeen = nextSeen ?? seen;
  const seenKey = keptSeen?.join(",");
  useEffect(() => {
    if (batchId && next !== null)
      writeRow(batchId, { ids: key.split(","), fresh: next, ...(keptSeen ? { accounts: keptSeen } : {}) });
    // `keptSeen` is its key's value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId, next, key, seenKey]);
  const hasNew = (id: WizardStep) => (id === "categories" ? fresh : id === "accounts" && freshAccounts);
  const steps = stepperState(row, current).map<StepperStep>((s, i) =>
    row[i] && hasNew(row[i].id) && s.state !== "current"
      ? { label: s.label, state: "error", reason: "new" }
      : s,
  );
  const blocked = finishBlocked(row.map((r) => ({ hasNew: hasNew(r.id) })));
  return { row, steps, blocked };
}
