import { categoryName } from "./categories.ts";
import { SYSTEM_TREE, type CategoryKind } from "./catalogue.ts";
import { CATEGORY_NOTIONS, type CategoryNotion } from "./category-names.ts";

/**
 * The labels of a history file matched with the space's category tree (BUD-21@PoC FR 7, FR 8, FR 25, EC 1–5, EC 12;
 * wave 2 row 234), pure. The file's categories lead: a file category with subcategories is a group, a subcategory a
 * category in it, a file category without subcategories a category (in the history group of its type). A label takes
 * the user's choice, else the matching the user confirmed before, else the service category of its name, else the
 * category of its name, else a similar category of its type (another language, a few letters apart: owner decision
 * 2026-11-30), else a category to be created. The same labels, tree, answers and counts give the same plan.
 */

/** The history groups' names (lead decision: the canvas has no board yet), one per type (FR 7). */
export const HISTORY_GROUP_NAMES = { expense: "Витрати з історії", income: "Доходи з історії" } as const;

const APOSTROPHES = /[’ʼ‘`´]/gu;

/** EC1: a label without case, diacritics and extra spaces; the apostrophes of Ukrainian are one (lead decision). */
export function labelKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .normalize("NFC")
    .replace(APOSTROPHES, "'")
    .toLocaleLowerCase("uk")
    .trim()
    .replace(/\s+/gu, " ");
}

/** FR 7: a name without case, diacritics, spaces and punctuation («HealthCare» and «health care» are one). */
export const compactKey = (text: string): string => labelKey(text).replace(/[\s\p{P}\p{S}]/gu, "");

/** FR 7: the letter edits allowed between two compact names — 1 for 4–7 letters, 2 from 8, by the shorter; else 0. */
export function allowedEdits(a: string, b: string): number {
  const n = Math.min([...a].length, [...b].length);
  return n < 4 ? 0 : n <= 7 ? 1 : 2;
}

/** The edit distance (insert, delete, replace one letter) of two names, by code points. */
export function editDistance(a: string, b: string): number {
  return distanceOf([...a], [...b]);
}

/** FR 7: the words of a name (split at spaces and punctuation), each compact, by code points. */
export function wordsOf(text: string): string[][] {
  return labelKey(text)
    .split(/[\s\p{P}\p{S}]+/u)
    .filter((w) => w !== "")
    .map((w) => [...w]);
}

/**
 * Security review #852; FR 7 by words (lead decision 2026-11-30, «Страхування житла» is not «Страхування життя»):
 * whether two names are similar — a name of one word is compared as a whole; names of several words must have the
 * same number of words and every differing word must be within its own allowed edits. The length gap is checked
 * before the edit distance, so a long label costs O(1) per name (the allowed edits are at most 2 per word); the
 * rank (the edits in all words), else null.
 */
function similarRank(x: readonly (readonly string[])[], y: readonly (readonly string[])[]): number | null {
  if (x.length !== y.length) return null;
  let total = 0;
  for (const [i, a] of x.entries()) {
    const b = y[i]!;
    const n = Math.min(a.length, b.length);
    const allowed = n < 4 ? 0 : n <= 7 ? 1 : 2;
    if (Math.abs(a.length - b.length) > allowed) return null;
    const d = distanceWithin(a, b, allowed);
    if (d > allowed) return null;
    total += d;
  }
  return total;
}

/** The edit distance of two names when it is at most `max`, else more than `max`: only the diagonal band, stopped early. */
function distanceWithin(x: readonly string[], y: readonly string[], max: number): number {
  const over = max + 1;
  let prev = Array.from({ length: y.length + 1 }, (_, j) => (j <= max ? j : over));
  for (let i = 1; i <= x.length; i++) {
    const row = new Array<number>(y.length + 1).fill(over);
    row[0] = i <= max ? i : over;
    let least = row[0];
    for (let j = Math.max(1, i - max); j <= Math.min(y.length, i + max); j++) {
      row[j] = Math.min(over, prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
      least = Math.min(least, row[j]!);
    }
    if (least > max) return over;
    prev = row;
  }
  return prev[y.length]!;
}

function distanceOf(x: readonly string[], y: readonly string[]): number {
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++)
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[y.length]!;
}

const NOTIONS = CATEGORY_NOTIONS.map((n) => {
  const keys = [...new Set(n.names.map(compactKey))];
  const points = keys.map((k) => wordsOf(n.names.find((name) => compactKey(name) === k)!));
  return { ...n, keys, points };
});
const NOTION_BY_ID = new Map(NOTIONS.map((n) => [n.id, n]));

/** Security review #852: the compact names of a tree, once per plan rather than once per label. */
const NAMES = new WeakMap<readonly PlanCategory[], Map<PlanCategory, { key: string; points: string[][] }>>();
function namesOf(
  categories: readonly PlanCategory[],
): Map<PlanCategory, { key: string; points: string[][] }> {
  let names = NAMES.get(categories);
  if (!names) {
    names = new Map(
      categories.map((c) => {
        const key = compactKey(c.name);
        return [c, { key, points: wordsOf(c.name) }];
      }),
    );
    NAMES.set(categories, names);
  }
  return names;
}

/**
 * FR 7 (owner decision 2026-11-30): the categories of the space similar to a label, of the given types — those at the
 * best rank: 0 — the same compact name or a known name of the same notion (its wider standard notion when none of its
 * own is in the space), else the fewest letter edits within the allowed ones to the category's name or to a known
 * name of its notion. Empty — none.
 */
export function similarCategories(
  label: string,
  kinds: ReadonlySet<CategoryKind>,
  categories: readonly PlanCategory[],
  /** A subcategory of the file: generic words («Інше») are not matched. */
  subcategory = false,
): PlanCategory[] {
  const key = compactKey(label);
  if (key === "") return [];
  const points = wordsOf(label);
  const pool = categories.filter((c) => c.state !== "retired" && kinds.has(c.kind));
  const names = namesOf(categories);
  const keyOf = new Map(pool.map((c) => [c.id, names.get(c)!.key]));
  const pointsOf = new Map(pool.map((c) => [c.id, names.get(c)!.points]));
  const notions = NOTIONS.filter((n) => kinds.has(n.kind) && !(subcategory && n.generic));
  const ofNotion = (n: CategoryNotion & { keys: string[] }): PlanCategory[] => {
    const own = pool.filter((c) => n.keys.includes(keyOf.get(c.id)!));
    const wider = n.wider === undefined ? undefined : NOTION_BY_ID.get(n.wider);
    return own.length > 0 || !wider ? own : pool.filter((c) => wider.keys.includes(keyOf.get(c.id)!));
  };
  const ranked = new Map<string, { category: PlanCategory; rank: number }>();
  const add = (cs: readonly PlanCategory[], rank: number) => {
    for (const c of cs)
      if ((ranked.get(c.id)?.rank ?? Infinity) > rank) ranked.set(c.id, { category: c, rank });
  };
  for (const c of pool) {
    const other = keyOf.get(c.id)!;
    const d = other === key ? 0 : similarRank(points, pointsOf.get(c.id)!);
    if (d !== null) add([c], d);
  }
  for (const n of notions) {
    let best = Infinity;
    for (const [i, k] of n.keys.entries()) {
      const d = k === key ? 0 : similarRank(points, n.points[i]!);
      if (d !== null) best = Math.min(best, d);
    }
    if (best !== Infinity) add(ofNotion(n), best);
  }
  const top = Math.min(...[...ranked.values()].map((r) => r.rank));
  return [...ranked.values()].filter((r) => r.rank === top).map((r) => r.category);
}

/** The key of a label: its file category and its subcategory (empty — none). */
export const leafKey = (category: string, subcategory: string | null): string =>
  `${labelKey(category)}\u001f${subcategory === null ? "" : labelKey(subcategory)}`;

/** A label of the file as printed, with its rows' signs (transfers by the transfer column are not labels, FR 8). */
export interface FileLabelCount {
  readonly category: string | null;
  readonly subcategory: string | null;
  readonly negative: number;
  readonly positive: number;
}

export interface PlanGroup {
  readonly id: string;
  readonly name: string;
  readonly kind: CategoryKind;
  /** The history group of this type (FR 7); null — any other group. */
  readonly historyKind: "expense" | "income" | null;
}

export interface PlanCategory {
  readonly id: string;
  readonly groupId: string;
  readonly name: string;
  readonly kind: CategoryKind;
  readonly state: "active" | "hidden" | "retired";
  readonly systemKey: string | null;
  readonly mergedInto: string | null;
}

/** FR 6: the user's answer for one label (named as printed: any of its variants). */
export type LabelChoice = {
  readonly category: string | null;
  readonly subcategory: string | null;
} & (
  | { readonly action: "category"; readonly categoryId: string; readonly show?: boolean }
  | { readonly action: "create" }
  | { readonly action: "transfer" }
);

/** FR 25: a label's matching confirmed before; `categoryId` null — a transfer. */
export interface RememberedLabel {
  readonly key: string;
  readonly categoryId: string | null;
}

export type LabelQuestion =
  "equal-signs" | "opposite-sign" | "hidden-category" | "duplicate-name" | "name-invalid";

export type GroupTarget =
  | { readonly kind: "group"; readonly groupId: string; readonly name: string }
  /** A group created from the file category (`name` null — not a valid name). */
  | { readonly kind: "new"; readonly name: string | null }
  /** The history group of the category's type; `groupId` null — created now. */
  | { readonly kind: "history"; readonly groupId: string | null; readonly name: string };

export type LabelOutcome =
  | {
      readonly action: "category";
      readonly categoryId: string;
      readonly name: string;
      readonly hidden: boolean;
      /** EC3: a hidden category the user shows again at the confirmation. */
      readonly show: boolean;
      readonly source: "name" | "remembered" | "choice" | "similar";
      /**
       * FR 7: a similar match (`source` «similar») — every similar category of the same rank, the chosen one first;
       * more than one is a question with these answers.
       */
      readonly candidates?: readonly { readonly categoryId: string; readonly name: string }[];
    }
  | {
      readonly action: "create";
      /** null — the label is no valid name (a question: map it to a category). */
      readonly name: string | null;
      readonly kind: "expense" | "income";
      readonly group: GroupTarget;
      readonly source: "new" | "choice";
    }
  | { readonly action: "transfer"; readonly source: "service" | "remembered" | "choice" }
  | { readonly action: "skip"; readonly reason: "service-category" };

export interface PlannedLabel {
  readonly key: string;
  /** As printed: the variant of most rows. */
  readonly category: string;
  readonly subcategory: string | null;
  /** Every spelling of the label in the file (EC1), most rows first. */
  readonly variants: readonly { readonly category: string | null; readonly subcategory: string | null }[];
  readonly rows: number;
  /** The file category this label is a subcategory of (its key); null — a category of its own. */
  readonly groupKey: string | null;
  readonly outcome: LabelOutcome;
  readonly questions: readonly LabelQuestion[];
}

export interface PlannedGroup {
  readonly key: string;
  readonly category: string;
  readonly rows: number;
  readonly kind: "expense" | "income";
  readonly target: Exclude<GroupTarget, { kind: "history" }>;
  readonly questions: readonly LabelQuestion[];
}

export interface LabelPlan {
  readonly labels: readonly PlannedLabel[];
  /** File categories with subcategories that match a group or need one. */
  readonly groups: readonly PlannedGroup[];
  /** The history groups to be created. */
  readonly historyGroups: readonly { readonly kind: "expense" | "income"; readonly name: string }[];
}

export type ChoiceIssue = "unknown-label" | "unknown-category" | "duplicate";

export interface LabelPlanInput {
  readonly counts: readonly FileLabelCount[];
  readonly groups: readonly PlanGroup[];
  readonly categories: readonly PlanCategory[];
  readonly remembered: readonly RememberedLabel[];
  readonly choices: readonly LabelChoice[];
  /** FR 7: how many transactions of the space each category has — the choice among similar ones; absent — none. */
  readonly transactions?: ReadonlyMap<string, number>;
}

export type LabelPlanResult =
  | { readonly ok: true; readonly plan: LabelPlan }
  | { readonly ok: false; readonly refusal: { readonly index: number; readonly issue: ChoiceIssue } };

const SERVICE_NAMES = new Map(
  SYSTEM_TREE.filter((g) => g.kind === "service").flatMap((g) =>
    g.categories.map((c) => [labelKey(c.name), c.key] as const),
  ),
);

const byRows = <T extends { rows: number; key: string }>(a: T, b: T): number =>
  b.rows - a.rows || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/** FR 7: the type by the sign of most rows; as many of each — «витрата», and a question (EC4). */
function kindOf(negative: number, positive: number): { kind: "expense" | "income"; tie: boolean } {
  return { kind: positive > negative ? "income" : "expense", tie: positive === negative };
}

interface Leaf {
  key: string;
  catKey: string;
  name: string;
  variants: { category: string | null; subcategory: string | null; rows: number; text: string }[];
  rows: number;
  negative: number;
  positive: number;
}

/** BUD-21 FR 7, FR 8, FR 25: the plan of the file's labels, or the refusal of a choice. */
export function planLabels(input: LabelPlanInput): LabelPlanResult {
  // A label is its file category and subcategory; a subcategory without a category is a category (as the tree shows).
  const leaves = new Map<string, Leaf>();
  const withSubs = new Set<string>();
  for (const c of input.counts) {
    const category = c.category ?? c.subcategory;
    if (category === null) continue;
    const sub = c.category !== null ? c.subcategory : null;
    const key = leafKey(category, sub);
    const leaf = leaves.get(key) ?? {
      key,
      catKey: labelKey(category),
      name: sub ?? category,
      variants: [],
      rows: 0,
      negative: 0,
      positive: 0,
    };
    const rows = c.negative + c.positive;
    leaf.variants.push({
      category: c.category,
      subcategory: c.subcategory,
      rows,
      text: `${category}\u001f${sub ?? ""}`,
    });
    leaf.rows += rows;
    leaf.negative += c.negative;
    leaf.positive += c.positive;
    leaves.set(key, leaf);
    if (sub !== null) withSubs.add(leaf.catKey);
  }
  for (const leaf of leaves.values()) {
    leaf.variants.sort((a, b) => b.rows - a.rows || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
    const first = leaf.variants[0]!;
    leaf.name = (first.category !== null ? first.subcategory : null) ?? first.category ?? first.subcategory!;
  }

  const inUse = input.categories.filter((c) => c.state !== "retired");
  // The first category in use of each name (names are unique in the space without case, FR 2).
  const byName = new Map<string, PlanCategory>();
  for (const c of inUse)
    if (c.kind !== "service" && !byName.has(labelKey(c.name))) byName.set(labelKey(c.name), c);
  const byId = new Map(input.categories.map((c) => [c.id, c]));
  const choices = new Map<string, LabelChoice>();
  for (const [index, choice] of input.choices.entries()) {
    const category = choice.category ?? choice.subcategory;
    const key =
      category === null ? "" : leafKey(category, choice.category !== null ? choice.subcategory : null);
    if (!leaves.has(key)) return { ok: false, refusal: { index, issue: "unknown-label" } };
    if (choices.has(key)) return { ok: false, refusal: { index, issue: "duplicate" } };
    if (choice.action === "category") {
      const target = byId.get(choice.categoryId);
      if (!target || target.state === "retired" || target.kind === "service")
        return { ok: false, refusal: { index, issue: "unknown-category" } };
    }
    choices.set(key, choice);
  }
  const remembered = new Map(input.remembered.map((r) => [r.key, r.categoryId]));
  /** A category in use for an id: a merged one gives its target (FR 8 keeps `mergedInto` flat). */
  const live = (id: string): PlanCategory | null => {
    const c = byId.get(id);
    const target = c?.state === "retired" && c.mergedInto ? byId.get(c.mergedInto) : c;
    return target && target.state !== "retired" ? target : null;
  };
  const matched = (
    c: PlanCategory,
    source: "name" | "remembered" | "choice" | "similar",
    show = false,
  ): Extract<LabelOutcome, { action: "category" }> => ({
    action: "category",
    categoryId: c.id,
    name: c.name,
    hidden: c.state === "hidden",
    show: c.state === "hidden" && show,
    source,
  });

  // FR 7: the similar categories of the label's type (a tie of signs — either), most transactions first, then by name.
  const collator = new Intl.Collator("uk");
  const similarOf = (leaf: Leaf): PlanCategory[] => {
    const sign = kindOf(leaf.negative, leaf.positive);
    const kinds = new Set<CategoryKind>(sign.tie ? ["expense", "income"] : [sign.kind]);
    const rows = (c: PlanCategory) => input.transactions?.get(c.id) ?? 0;
    return similarCategories(leaf.name, kinds, input.categories, !leaf.key.endsWith("\u001f")).sort(
      (a, b) => rows(b) - rows(a) || collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1),
    );
  };

  // File categories with subcategories: a group of the space by name (never the service group), else a new one.
  const sorted = [...leaves.values()].sort(byRows);
  const fileGroups = new Map<
    string,
    { key: string; category: string; rows: number; negative: number; positive: number }
  >();
  for (const leaf of sorted) {
    if (!withSubs.has(leaf.catKey)) continue;
    const g = fileGroups.get(leaf.catKey) ?? {
      key: leaf.catKey,
      category: leaf.variants[0]!.category ?? leaf.name,
      rows: 0,
      negative: 0,
      positive: 0,
    };
    g.rows += leaf.rows;
    g.negative += leaf.negative;
    g.positive += leaf.positive;
    fileGroups.set(leaf.catKey, g);
  }
  const spaceGroup = (key: string) =>
    input.groups.find((g) => g.kind !== "service" && labelKey(g.name) === key) ?? null;

  const outcomes = new Map<string, LabelOutcome>();
  for (const leaf of sorted) {
    const choice = choices.get(leaf.key);
    if (choice) {
      outcomes.set(
        leaf.key,
        choice.action === "category"
          ? matched(byId.get(choice.categoryId)!, "choice", choice.show ?? false)
          : choice.action === "transfer"
            ? { action: "transfer", source: "choice" }
            : {
                action: "create",
                name: null,
                kind: "expense",
                group: { kind: "new", name: null },
                source: "choice",
              },
      );
      continue;
    }
    if (remembered.has(leaf.key)) {
      const id = remembered.get(leaf.key)!;
      const target = id === null ? null : live(id);
      if (id === null || target?.kind === "service") {
        outcomes.set(leaf.key, { action: "transfer", source: "remembered" });
        continue;
      }
      if (target) {
        outcomes.set(leaf.key, matched(target, "remembered"));
        continue;
      }
    }
    // EC12: «Переказ» is a transfer, «Коригування» is no category of income or expenses.
    const service = SERVICE_NAMES.get(labelKey(leaf.name)) ?? SERVICE_NAMES.get(leaf.catKey);
    if (service === "transfer") outcomes.set(leaf.key, { action: "transfer", source: "service" });
    else if (service === "adjustment") outcomes.set(leaf.key, { action: "skip", reason: "service-category" });
    else {
      const found = byName.get(labelKey(leaf.name));
      const similar = found ? [] : similarOf(leaf);
      outcomes.set(
        leaf.key,
        found
          ? matched(found, "name")
          : similar.length > 0
            ? {
                ...matched(similar[0]!, "similar"),
                candidates: similar.map((c) => ({ categoryId: c.id, name: c.name })),
              }
            : {
                action: "create",
                name: null,
                kind: "expense",
                group: { kind: "new", name: null },
                source: "new",
              },
      );
    }
  }

  // The groups that a category is created in, or that match one of the space.
  const groups: PlannedGroup[] = [];
  const groupNames = new Set(input.groups.map((g) => labelKey(g.name)));
  const freeGroupName = (base: string): string | null => {
    for (let n = 1; n < 100; n++) {
      const name = categoryName(n === 1 ? base : `${base} ${n}`);
      if (name === undefined) return null;
      if (!groupNames.has(labelKey(name))) {
        groupNames.add(labelKey(name));
        return name;
      }
    }
    return null;
  };
  const creating = new Set(
    sorted
      .filter((l) => withSubs.has(l.catKey) && outcomes.get(l.key)!.action === "create")
      .map((l) => l.catKey),
  );
  const creates = (catKey: string) => creating.has(catKey);
  for (const g of fileGroups.values()) {
    const existing = spaceGroup(g.key);
    if (!existing && !creates(g.key)) continue;
    const sign = kindOf(g.negative, g.positive);
    groups.push({
      key: g.key,
      category: g.category,
      rows: g.rows,
      kind: existing ? (existing.kind as "expense" | "income") : sign.kind,
      target: existing
        ? { kind: "group", groupId: existing.id, name: existing.name }
        : { kind: "new", name: freeGroupName(g.category) },
      questions: !existing && sign.tie ? ["equal-signs"] : [],
    });
  }
  const groupOf = new Map(groups.map((g) => [g.key, g]));
  const historyGroups: { kind: "expense" | "income"; name: string }[] = [];
  const historyGroup = (kind: "expense" | "income"): GroupTarget => {
    const existing = input.groups.find((g) => g.historyKind === kind);
    if (existing) return { kind: "history", groupId: existing.id, name: existing.name };
    let made = historyGroups.find((h) => h.kind === kind);
    if (!made) {
      made = { kind, name: freeGroupName(HISTORY_GROUP_NAMES[kind]) ?? HISTORY_GROUP_NAMES[kind] };
      historyGroups.push(made);
    }
    return { kind: "history", groupId: null, name: made.name };
  };

  // New categories' names: unique in the space (FR 2); a taken one gets its group's name in brackets (EC2), then a number.
  const names = new Set(inUse.map((c) => labelKey(c.name)));
  const freeName = (base: string, group: string | null): { name: string | null; renamed: boolean } => {
    const stem = group !== null ? `${base} (${group})` : base;
    const tries = group !== null ? [base, stem] : [base];
    for (let n = 2; n < 100; n++) tries.push(`${stem} ${n}`);
    for (const [i, t] of tries.entries()) {
      const name = categoryName(t);
      if (name === undefined) return { name: null, renamed: false };
      if (!names.has(labelKey(name))) {
        names.add(labelKey(name));
        return { name, renamed: i > 0 };
      }
    }
    return { name: null, renamed: false };
  };

  const labels: PlannedLabel[] = sorted.map((leaf) => {
    let outcome = outcomes.get(leaf.key)!;
    const questions: LabelQuestion[] = [];
    if (outcome.action === "category" && outcome.hidden && !outcome.show) questions.push("hidden-category");
    if (outcome.action === "create") {
      const sign = kindOf(leaf.negative, leaf.positive);
      const fileGroup = withSubs.has(leaf.catKey) ? groupOf.get(leaf.catKey)! : null;
      const kind = fileGroup ? fileGroup.kind : sign.kind;
      if (sign.tie) questions.push("equal-signs");
      else if (fileGroup && sign.kind !== kind) questions.push("opposite-sign");
      const group: GroupTarget = fileGroup ? fileGroup.target : historyGroup(kind);
      const groupName = group.kind === "new" ? (group.name ?? fileGroup!.category) : group.name;
      const free = freeName(leaf.name, fileGroup ? groupName : null);
      if (free.renamed) questions.push("duplicate-name");
      if (free.name === null || (group.kind === "new" && group.name === null)) questions.push("name-invalid");
      outcome = { ...outcome, name: free.name, kind, group };
    }
    const first = leaf.variants[0]!;
    return {
      key: leaf.key,
      category: first.category ?? first.subcategory!,
      subcategory: first.category !== null ? first.subcategory : null,
      variants: leaf.variants.map((v) => ({ category: v.category, subcategory: v.subcategory })),
      rows: leaf.rows,
      groupKey: withSubs.has(leaf.catKey) ? leaf.catKey : null,
      outcome,
      questions,
    };
  });
  return { ok: true, plan: { labels, groups, historyGroups } };
}
