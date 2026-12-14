import { foldedLabel, categoryKey } from "./category-ids.ts";
import { fileCategoryKey, fileCategoryLabel } from "./file-categories.ts";
import { openFile } from "./review-rows.ts";
import type { ReviewBatchesTx } from "./decisions.ts";
import type { ParseTx } from "./parse.ts";
import type { Decided, FileCategoriesMode } from "./review.ts";

/**
 * IMP-08@main-flows FR 9, FR 10, FR 11 (G15 part 1): the step «Категорії» of one file — the categories its rows name with
 * the number of rows each, what the system suggests for each (the history import's matching, kept by module categories),
 * the person's decisions and the summary above the table. Read only; the same file, decisions and tree give the same list.
 */

/** A label of the file as its rows print it. */
export interface FileLabel {
  /** The label's key (the slot of its decision). */
  readonly key: string;
  /** The label as the decision names it back (`value`): the first spelling in the file. */
  readonly label: string;
  readonly count: number;
}

/** What the file's rows hold, read in the batch's transaction. */
export interface FileCategoryRead {
  readonly version: number;
  /** The rows of the file. */
  readonly transactions: number;
  /** The file has the user's category column (the step is in the row of steps only for such a file). */
  readonly applicable: boolean;
  /** Most rows first, then by key. */
  readonly labels: readonly FileLabel[];
  /** The file's decisions of the step, by slot. */
  readonly decisions: readonly Decided[];
}

/** The file's labels with their rows counted, and the file's decisions on them. */
export async function fileCategoryRead(
  tx: ReviewBatchesTx & ParseTx,
  open: (purpose: string, sealed: Uint8Array) => Promise<Uint8Array>,
  batchId: string,
  batchFileId: string,
): Promise<FileCategoryRead> {
  const f = await openFile(tx, open, batchId, batchFileId);
  const events = f.sealed.events.events;
  const found = new Map<string, { label: string; count: number }>();
  let applicable = false;
  for (const e of events) {
    if (e.category !== undefined || e.subcategory !== undefined) applicable = true;
    const key = fileCategoryKey(e);
    const label = fileCategoryLabel(e);
    if (key === null || label === null) continue;
    const seen = found.get(key);
    if (seen) seen.count += 1;
    else found.set(key, { label, count: 1 });
  }
  const labels = [...found]
    .map(([key, v]) => ({ key, label: v.label, count: v.count }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return {
    version: (await tx.findBatch(batchId))!.version,
    transactions: events.length,
    applicable,
    labels,
    decisions: f.decisions.filter((d) => d.decision.fileId === batchFileId),
  };
}

/** The names a list asks module categories about: the labels, the names a decision makes, the ids a decision maps to. */
export function fileCategoryQuestions(read: FileCategoryRead): {
  readonly labels: readonly string[];
  readonly ids: readonly string[];
} {
  const labels = new Set(read.labels.map((l) => l.label));
  const ids = new Set<string>();
  for (const { decision: d } of read.decisions) {
    if (d.kind !== "file-category") continue;
    if (d.action === "create") labels.add(d.name ?? d.value);
    if (d.action === "map" && d.categoryId) ids.add(d.categoryId);
  }
  return { labels: [...labels].sort(), ids: [...ids].sort() };
}

/** What module categories answers (its `FileCategoryMatches`). */
export interface CategoryAnswer {
  readonly matches: readonly {
    readonly label: string;
    readonly kind: "same" | "similar" | "none";
    readonly categoryId: string | null;
    readonly name: string | null;
    readonly groupName: string | null;
    readonly transfer: boolean;
  }[];
  readonly named: readonly {
    readonly id: string;
    readonly name: string;
    readonly groupName: string;
    readonly transfer: boolean;
  }[];
  readonly spaceCategories: number;
}

export interface FileCategoryTarget {
  readonly categoryId: string;
  readonly name: string;
  readonly groupName: string;
}

export interface FileCategoryItem {
  readonly key: string;
  readonly label: string;
  readonly count: number;
  /** FR 11: the match of the label with the space's categories — `same` (sure), `similar` (to be checked), `none` (new). */
  readonly status: "same" | "similar" | "none";
  /** FR 10: the label goes to «Переказ» (decided or suggested): transfers are not counted in the expenses. */
  readonly transfer: boolean;
  /** What the system suggests: a category to map to, or a new category of the label's name; the person's choice is `decision`. */
  readonly suggestion:
    | { readonly action: "map"; readonly category: FileCategoryTarget }
    | { readonly action: "create"; readonly name: string };
  /** The person's decision; null — none yet. */
  readonly decision:
    | null
    | { readonly action: "skip" }
    | { readonly action: "map"; readonly category: FileCategoryTarget | null }
    | {
        readonly action: "create";
        readonly name: string;
        readonly groupId: string | null;
        readonly newGroup: { readonly name: string; readonly type: "expense" | "income" } | null;
      };
  /** Why the name a «створити» makes cannot be made: the space has it (`existing`) or another label of the file makes it too (`file`). */
  readonly duplicate: "existing" | "file" | null;
}

export interface FileCategoryList {
  readonly version: number;
  readonly applicable: boolean;
  readonly mode: FileCategoriesMode;
  readonly summary: {
    readonly transactions: number;
    /** Rows that name a category. */
    readonly withCategory: number;
    /** Rows that take their category from the file (the source «з файлу»): all that name one, none with «без категорій». */
    readonly carried: number;
    readonly withoutCategory: number;
    readonly fileCategories: number;
    readonly spaceCategories: number;
    /** Labels that go to a category of the space (the same name, or mapped). */
    readonly existing: number;
    readonly newCategories: number;
    readonly newGroups: number;
    /** Rows that go to «Переказ». */
    readonly transfers: number;
  };
  /** FR 9: the labels whose name is a category of the space and nobody decided otherwise — one line, no decision needed. */
  readonly unchanged: readonly {
    readonly key: string;
    readonly label: string;
    readonly count: number;
    readonly category: FileCategoryTarget;
  }[];
  readonly items: readonly FileCategoryItem[];
}

/** The list of the file's categories from what the rows hold, the decisions and module categories' answer. */
export function composeFileCategories(read: FileCategoryRead, answer: CategoryAnswer): FileCategoryList {
  const matchOf = new Map(answer.matches.map((m) => [m.label, m]));
  const namedOf = new Map(answer.named.map((n) => [n.id, n]));
  const target = (m: { categoryId: string | null; name: string | null; groupName: string | null }) =>
    m.categoryId === null
      ? null
      : { categoryId: m.categoryId, name: m.name ?? "", groupName: m.groupName ?? "" };
  const decisions = new Map<string, Extract<Decided["decision"], { kind: "file-category" }>>();
  let mode: FileCategoriesMode = "carry";
  for (const { decision: d } of read.decisions) {
    if (d.kind === "file-categories") mode = d.mode;
    if (d.kind === "file-category") decisions.set(categoryKey(d.value), d);
  }
  // FR 9: a name that two labels of the file make, or that the space has, cannot be made twice.
  const madeNames = new Map<string, number>();
  for (const d of decisions.values())
    if (d.action === "create") {
      const folded = foldedLabel(d.name ?? d.value);
      madeNames.set(folded, (madeNames.get(folded) ?? 0) + 1);
    }
  const unchanged: FileCategoryList["unchanged"][number][] = [];
  const items: FileCategoryItem[] = [];
  for (const l of read.labels) {
    const m = matchOf.get(l.label) ?? {
      kind: "none" as const,
      categoryId: null,
      name: null,
      groupName: null,
      transfer: false,
    };
    const d = decisions.get(l.key);
    const found = target(m);
    if (m.kind === "same" && !m.transfer && !d && found) {
      unchanged.push({ key: l.key, label: l.label, count: l.count, category: found });
      continue;
    }
    const suggestion: FileCategoryItem["suggestion"] =
      found && m.kind !== "none" ? { action: "map", category: found } : { action: "create", name: l.label };
    let decision: FileCategoryItem["decision"] = null;
    let transfer = suggestion.action === "map" && m.transfer;
    let duplicate: FileCategoryItem["duplicate"] = null;
    if (d?.action === "skip") {
      decision = { action: "skip" };
      transfer = false;
    } else if (d?.action === "map") {
      const n = d.categoryId ? namedOf.get(d.categoryId) : undefined;
      decision = {
        action: "map",
        category: n ? { categoryId: n.id, name: n.name, groupName: n.groupName } : null,
      };
      transfer = n?.transfer ?? false;
    } else if (d?.action === "create") {
      const name = d.name ?? d.value;
      decision = {
        action: "create",
        name,
        groupId: d.groupId ?? null,
        newGroup: d.newGroup ? { name: d.newGroup.name, type: d.newGroup.type } : null,
      };
      transfer = false;
      const own = matchOf.get(name);
      duplicate =
        own?.kind === "same" ? "existing" : (madeNames.get(foldedLabel(name)) ?? 0) > 1 ? "file" : null;
    }
    items.push({
      key: l.key,
      label: l.label,
      count: l.count,
      status: m.kind,
      transfer,
      suggestion,
      decision,
      duplicate,
    });
  }
  const withCategory = read.labels.reduce((n, l) => n + l.count, 0);
  const off = mode === "none";
  // «Пропустити»: the rows of that label are not carried either.
  const skipped = items.filter((i) => i.decision?.action === "skip").reduce((n, i) => n + i.count, 0);
  const carried = off ? 0 : withCategory - skipped;
  const effective = (i: FileCategoryItem) => i.decision?.action ?? i.suggestion.action;
  const newGroups = new Set<string>();
  for (const i of items)
    if (i.decision?.action === "create" && i.decision.newGroup)
      newGroups.add(`${i.decision.newGroup.type}:${foldedLabel(i.decision.newGroup.name)}`);
  return {
    version: read.version,
    applicable: read.applicable,
    mode,
    summary: {
      transactions: read.transactions,
      withCategory,
      carried,
      withoutCategory: read.transactions - carried,
      fileCategories: read.labels.length,
      spaceCategories: answer.spaceCategories,
      existing: off ? 0 : unchanged.length + items.filter((i) => effective(i) === "map").length,
      newCategories: off ? 0 : items.filter((i) => effective(i) === "create").length,
      newGroups: off ? 0 : newGroups.size,
      transfers: off ? 0 : items.filter((i) => i.transfer).reduce((n, i) => n + i.count, 0),
    },
    unchanged,
    items,
  };
}
