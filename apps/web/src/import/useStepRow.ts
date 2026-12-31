import { useCallback, useEffect, useMemo, useState } from "react";
import type { MessageKey } from "@willowsum/i18n";
import { buildStepRow, diffStepRow, finishBlocked, type StepperStep } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { importPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { loadReadiness, shared, sharedBatch, sharedParse } from "./api.ts";
import { useOnReadAgain } from "./readAgain.ts";
import { loadAccountRows } from "./accountsApi.ts";
import { loadAccountsNeed } from "./accountSkip.ts";
import { rowId } from "./accountsModel.ts";
import { loadFileCategories } from "./categoriesApi.ts";
import { blockerOf, type Refusal } from "./readiness.ts";

export type WizardStep = "files" | "accounts" | "categories" | "review" | "result";

const LABEL: Record<WizardStep, MessageKey> = {
  files: "import.step.files",
  accounts: "import.step.accounts",
  categories: "import.step.categories",
  review: "import.step.review",
  result: "import.step.result",
};

export interface RowStep {
  readonly id: WizardStep;
  readonly label: string;
  /** Nothing to choose here: «Далі» and «Назад» go past it. */
  readonly skipped: boolean;
  /** `skipped` is known from the server, so the row may say «не потрібен». */
  readonly notNeeded: boolean;
}

/**
 * CMP-14@main-flows «Крок, якого може не бути»: the row of the wizard's steps is always the same five. «Категорії»
 * (IMP-08@main-flows FR 5, FR 9) has something to choose only for a file with the user's category column; `null` — not
 * known yet (the files are still being read, or their lists cannot be read). «Рахунки» (FR 6, owner 2026-12-30) has
 * nothing to choose when `accounts` is false; unknown keeps the step.
 */
export function stepRow(
  t: (key: MessageKey) => string,
  categories: boolean | null,
  accounts: boolean | null = null,
): RowStep[] {
  return buildStepRow(
    (["files", "accounts", "categories", "review", "result"] as const).map((id) => ({
      id,
      label: t(LABEL[id]),
      exists: id === "categories" ? categories === true : id !== "accounts" || accounts !== false,
    })),
  ).map(({ id, label, skipped }) => ({
    id,
    label,
    skipped,
    notNeeded: skipped && (id === "accounts" ? accounts === false : categories === false),
  }));
}

/** The nearest step before or after `id` that has something to do (`null` — none). */
export const neighbour = (
  row: readonly { id: WizardStep; skipped?: boolean }[],
  id: WizardStep,
  by: -1 | 1,
): WizardStep | null => {
  for (let i = row.findIndex((r) => r.id === id) + by; row[i]; i += by)
    if (!row[i]!.skipped) return row[i]!.id;
  return null;
};

/** The address of a step of the batch. */
export const stepHref = (batchId: string, id: WizardStep): string => hrefFor(importPath(batchId, id));

/**
 * The steps of the row as the stepper shows them. An earlier step carries the done mark only when the server's readiness
 * says nothing of it is left (`unfinished`; `null` — not known, so no mark), never by its place alone; it stays open.
 */
export function stepperState(
  row: readonly RowStep[],
  current: WizardStep,
  unfinished: ReadonlySet<WizardStep> | null,
): StepperStep[] {
  const at = row.findIndex((r) => r.id === current);
  return row.map((r, i) => {
    const note = r.notNeeded ? { notNeeded: true } : {};
    const state =
      i === at
        ? "current"
        : i > at || r.notNeeded
          ? "unavailable"
          : unfinished === null || r.skipped || unfinished.has(r.id)
            ? "available"
            : "done";
    return { label: r.label, state, ...note };
  });
}

/** The step where a refusal of the server's readiness is settled. */
const owner = (refusals: readonly Refusal[]): WizardStep[] =>
  refusals.map((r) => (blockerOf([r])?.blocker === "accounts" ? "accounts" : "review"));

/**
 * What of the batch is still unfinished, by step; asked from the second step on. An applied import (rolled back too) has
 * nothing left; an answer that cannot be read is `null`.
 */
function useUnfinished(batchId: string | null, current: WizardStep): ReadonlySet<WizardStep> | null {
  const api = useAuthApi();
  const [known, setKnown] = useState<{ at: string; steps: ReadonlySet<WizardStep> | null } | null>(null);
  // ENG-08@engine FR 16: switched off in the middle of a step — the marks are asked anew, the earlier ones not shown.
  const [round, setRound] = useState(0);
  const at = batchId && current !== "files" ? `${batchId}/${current}/${round}` : null;
  useOnReadAgain(
    batchId ?? "",
    useCallback(() => setRound((n) => n + 1), []),
  );
  useEffect(() => {
    if (!at || !batchId) return;
    let live = true;
    void (async () => {
      const [batch, parse, readiness] = await Promise.all([
        sharedBatch(api, batchId),
        sharedParse(api, batchId),
        loadReadiness(api, batchId),
      ]);
      const state = batch.ok ? batch.data.state : null;
      let steps: Set<WizardStep> | null = null;
      if (state === "applied" || state === "rolled-back") steps = new Set();
      else if (readiness.ok && parse.ok) {
        steps = new Set(readiness.data.ready ? [] : owner(readiness.data.refusals));
        // The rows of an undecided account cannot be checked yet, so «Перевірка» is not finished either.
        if (steps.has("accounts")) steps.add("review");
        // With no file read, no step is finished, whatever the readiness lists.
        if (!parse.data.files.some((f) => f.state === "parsed"))
          steps = new Set(["files", "accounts", "categories", "review"]);
        // ENG-08@engine FR 16: until the files are read again nothing after «Файли» is finished.
        else if (parse.data.files.some((f) => f.readAgain))
          steps = new Set(["accounts", "categories", "review"]);
      }
      if (live) setKnown({ at, steps });
    })();
    return () => {
      live = false;
    };
  }, [api, batchId, at]);
  return known && known.at === at ? known.steps : null;
}

/**
 * Whether one of the files has the user's category column — the server's `applicable` of the list of its categories. The
 * files are those given (the step «Файли» passes the parsed ones) or, without them, the batch's accepted files. A list that
 * cannot be read adds no step; the step «Категорії» itself shows that error.
 */
function useCategoriesKnown(
  batchId: string | null,
  fileIds?: readonly string[],
): { has: boolean; settled: boolean; read: boolean } {
  const api = useAuthApi();
  const [known, setKnown] = useState({ has: false, settled: false, read: false });
  const key = fileIds ? fileIds.join(",") : null;
  useEffect(() => {
    if (!batchId) return;
    let live = true;
    void (async () => {
      let ids = key === null ? null : key.split(",").filter(Boolean);
      if (ids === null) {
        const b = await sharedBatch(api, batchId);
        ids = b.ok ? b.data.fileList.filter((f) => f.status === "accepted").map((f) => f.id) : [];
      }
      const lists = await Promise.all(ids.map((id) => loadFileCategories(api, batchId, id)));
      if (live)
        setKnown({
          has: lists.some((o) => o.ok && o.data.applicable),
          settled: ids.length > 0,
          read: lists.every((o) => o.ok),
        });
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

/**
 * Whether the batch needs «Рахунки»: false — the server's facts say nothing is left to ask there, null — not known
 * (yet). Asked again when the files change; a closed import answers as it was last shown.
 */
function useAccountsNeed(batchId: string | null, fileIds?: readonly string[]): boolean | "closed" | null {
  const api = useAuthApi();
  const [known, setKnown] = useState<{ at: string; need: boolean | "closed" | null } | null>(null);
  const at = batchId ? `${batchId}/${fileIds?.join(",") ?? ""}` : null;
  const [round, setRound] = useState(0);
  useOnReadAgain(
    batchId ?? "",
    useCallback(() => setRound((n) => n + 1), []),
  );
  useEffect(() => {
    if (!batchId || !at) return;
    let live = true;
    void loadAccountsNeed(api, batchId).then((n) => {
      const need =
        n.kind === "skip" ? false : n.kind === "needed" ? true : n.kind === "closed" ? "closed" : null;
      if (live) setKnown({ at, need });
    });
    return () => {
      live = false;
    };
  }, [api, batchId, at, round]);
  return known && known.at === at ? known.need : null;
}

// ——— IMP-08@main-flows AC 26 (#1793): the «!» on a step the row gained, and «Застосувати» blocked until it is opened ———

const ROW_KEY = (batchId: string) => `ws.import.row.${batchId}`;

interface RowMemory {
  /** The row as the last step after «Файли» showed it. */
  readonly ids: readonly string[];
  /** The row gained «Категорії» since, and that step has not been opened. */
  readonly fresh: boolean;
  /** «Рахунки» was «не потрібен» the last time; `newAccounts` — it is needed since and has not been opened. */
  readonly noAccounts?: boolean;
  readonly newAccounts?: boolean;
  /** IMP-09@main-flows AC1: the account rows of the batch as «Рахунки» last showed them; later ones are «є нове». */
  readonly accounts?: readonly string[];
}

function readRow(batchId: string): RowMemory | null {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(ROW_KEY(batchId)) ?? "null");
    if (typeof v !== "object" || v === null) return null;
    const { ids, fresh, accounts, noAccounts, newAccounts } = v as Record<string, unknown>;
    const known = Array.isArray(accounts) && accounts.every((x) => typeof x === "string");
    return Array.isArray(ids) && ids.every((x) => typeof x === "string") && typeof fresh === "boolean"
      ? {
          ids: ids as string[],
          fresh,
          noAccounts: noAccounts === true,
          newAccounts: newAccounts === true,
          ...(known ? { accounts: accounts as string[] } : {}),
        }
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
    void shared(api, `accounts/${batchId}`, () => loadAccountRows(api, batchId)).then((o) => {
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
  accountsOpen = false,
): {
  row: RowStep[];
  steps: StepperStep[];
  blocked: boolean;
  /** «Рахунки» is «не потрібен». */
  accountsSkipped: boolean;
  /** «Рахунки» became needed after it was «не потрібен» and waits to be opened. */
  accountsNew: boolean;
} {
  const { has, settled, read } = useCategoriesKnown(batchId, fileIds);
  const unfinished = useUnfinished(batchId, current);
  const accountIds = useAccountRowIds(batchId);
  const categories = has ? true : settled && read ? false : null;
  // Not asked on «Рахунки» itself (the step is there), on «Файли» before a file is read, nor on «Готово».
  const asked = current !== "accounts" && current !== "result" && fileIds?.length !== 0;
  const fetched = useAccountsNeed(asked ? batchId : null, fileIds);
  const answered = current === "result" ? "closed" : fetched;
  const need = accountsOpen
    ? true
    : answered === "closed"
      ? batchId && readRow(batchId)?.noAccounts
        ? false
        : null
      : answered;
  // The step the person is on is never «не потрібен».
  const row = useMemo(
    () => stepRow(t, categories, current === "accounts" ? null : need),
    [t, categories, current, need],
  );
  const key = row
    .filter((r) => !r.skipped)
    .map((r) => r.id)
    .join(",");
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
  // «Рахунки» that was «не потрібен» and is needed now is «є нове», until it is opened.
  const newAccounts =
    current !== "accounts" &&
    need !== false &&
    ((before?.newAccounts ?? false) || (need === true && (before?.noAccounts ?? false)));
  const noAccounts = current !== "accounts" && (need === null ? (before?.noAccounts ?? false) : !need);
  useEffect(() => {
    if (batchId && next !== null)
      writeRow(batchId, {
        ids: key.split(","),
        fresh: next,
        noAccounts,
        newAccounts,
        ...(keptSeen ? { accounts: keptSeen } : {}),
      });
    // `keptSeen` is its key's value.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchId, next, key, seenKey, noAccounts, newAccounts]);
  const hasNew = (id: WizardStep) =>
    id === "categories" ? fresh : id === "accounts" && (freshAccounts || newAccounts);
  const steps = stepperState(row, current, unfinished).map<StepperStep>((s, i) =>
    row[i] && hasNew(row[i].id) && s.state !== "current"
      ? { label: s.label, state: "error", reason: "new" }
      : s,
  );
  const blocked = finishBlocked(row.map((r) => ({ hasNew: hasNew(r.id) })));
  const accountsSkipped = row.some((r) => r.id === "accounts" && r.skipped);
  return { row, steps, blocked, accountsSkipped, accountsNew: newAccounts };
}
