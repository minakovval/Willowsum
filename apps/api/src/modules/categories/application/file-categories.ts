import { labelKey, similarCategories, type CategoryKind } from "../domain/index.ts";
import {
  createCategory,
  createGroup,
  type CategoriesDeps,
  type CategoriesTx,
  type Caller,
  type StoredCategory,
} from "./categories.ts";

/**
 * IMP-08@main-flows FR 9, FR 10 (G3 part 3): a category (and, if asked, its new group) made from a file's category column
 * when an import batch is applied. The caller (import-sessions) derives the ids from the batch, so a retried or a
 * simultaneous apply finds what the first try made: a category already stored under the id is `exists` and is not
 * changed. In one transaction of this module, under the tree's lock, with the module's own audit entries.
 */
export type FileCategoryGroup =
  | { readonly kind: "existing"; readonly id: string }
  | {
      readonly kind: "new";
      /** The derived id of the new group; a group already stored under it is taken. */
      readonly id: string;
      readonly name: string;
      readonly type: "expense" | "income";
    };

export interface FileCategoryInput {
  readonly id: string;
  readonly name: string;
  readonly group: FileCategoryGroup;
}

export type FileCategoryResult =
  | { readonly kind: "created" | "exists"; readonly categoryId: string }
  /** The name or the group is refused by the module's rules, or the group is not the space's (nothing written). */
  | { readonly kind: "invalid" }
  /** The space has a category (or a new group) of this name already: the person takes it instead. */
  | { readonly kind: "duplicate" };

export async function createFileCategory(
  deps: CategoriesDeps,
  tx: CategoriesTx,
  caller: Caller,
  input: FileCategoryInput,
): Promise<FileCategoryResult> {
  const { householdId } = caller;
  await tx.lockTree(householdId);
  if (await tx.category(householdId, input.id)) return { kind: "exists", categoryId: input.id };
  let groupId: string;
  if (input.group.kind === "existing") {
    const group = await tx.group(householdId, input.group.id);
    if (!group || group.kind === "service") return { kind: "invalid" };
    groupId = group.id;
  } else {
    const stored = await tx.group(householdId, input.group.id);
    if (stored) groupId = stored.id;
    else {
      const made = await createGroup({ ...deps, newId: () => input.group.id }, tx, caller, {
        name: input.group.name,
        kind: input.group.type,
      });
      if (made.kind === "name-taken") return { kind: "duplicate" };
      if (made.kind !== "ok") return { kind: "invalid" };
      groupId = made.value.id;
    }
  }
  const made = await createCategory({ ...deps, newId: () => input.id }, tx, caller, {
    groupId,
    name: input.name,
  });
  if (made.kind === "name-taken") return { kind: "duplicate" };
  if (made.kind !== "ok") return { kind: "invalid" };
  return { kind: "created", categoryId: made.value.id };
}

/**
 * IMP-08@main-flows FR 11 (G15 part 1): a label the file's category column prints against the space's tree. The rules are
 * the history import's (BUD-21 FR 7): the same name without case, diacritics and extra spaces — `same`; a similar category
 * (another language, a few letters apart) — `similar`, to be checked; none — `none` (a new category). Read only.
 */
export interface FileCategoryMatch {
  /** The label as asked. */
  readonly label: string;
  readonly kind: "same" | "similar" | "none";
  /** The category it matches; null with `none`. */
  readonly categoryId: string | null;
  readonly name: string | null;
  readonly groupName: string | null;
  /** The match is «Переказ» (FR 10: transfers are not counted in the expenses). */
  readonly transfer: boolean;
}

/** One category of the space as the picker and the summary name it. */
export interface FileCategoryNamed {
  readonly id: string;
  readonly name: string;
  readonly groupName: string;
  readonly transfer: boolean;
}

export interface FileCategoryMatches {
  /** One for each asked label, in the order asked. */
  readonly matches: readonly FileCategoryMatch[];
  /** The asked ids that name a category a file's label can be mapped to (the others are not in the list). */
  readonly named: readonly FileCategoryNamed[];
  /** How many categories of the space a label can be mapped to. */
  readonly spaceCategories: number;
}

/** A label is never matched to these: merged away or the balance adjustment. */
const mappable = (c: StoredCategory): boolean => c.state !== "retired" && c.systemKey !== "adjustment";

export async function matchFileCategories(
  tx: CategoriesTx,
  householdId: string,
  labels: readonly string[],
  ids: readonly string[],
): Promise<FileCategoryMatches> {
  const [groups, categories] = await Promise.all([
    tx.groups(householdId),
    tx.categories(householdId, { withRetired: true }),
  ]);
  const groupName = new Map(groups.map((g) => [g.id, g.name]));
  const pool = categories.filter(mappable);
  const named = (c: StoredCategory): FileCategoryNamed => ({
    id: c.id,
    name: c.name,
    groupName: groupName.get(c.groupId) ?? "",
    transfer: c.systemKey === "transfer",
  });
  const plan = categories.map((c) => ({
    id: c.id,
    groupId: c.groupId,
    name: c.name,
    kind: c.kind,
    state: c.state,
    systemKey: c.systemKey,
    mergedInto: c.mergedInto,
  }));
  const byId = new Map(pool.map((c) => [c.id, c]));
  const kinds = new Set<CategoryKind>(["expense", "income", "service"]);
  const matches = labels.map((label): FileCategoryMatch => {
    const none: FileCategoryMatch = {
      label,
      kind: "none",
      categoryId: null,
      name: null,
      groupName: null,
      transfer: false,
    };
    const key = labelKey(label);
    if (key === "") return none;
    const pick = (c: StoredCategory, kind: "same" | "similar"): FileCategoryMatch => ({
      label,
      kind,
      categoryId: c.id,
      name: c.name,
      groupName: groupName.get(c.groupId) ?? "",
      transfer: c.systemKey === "transfer",
    });
    // Deterministic: by name, then id — the same label and tree always give the same category.
    const order = (a: StoredCategory, b: StoredCategory) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    const same = pool.filter((c) => labelKey(c.name) === key).sort(order);
    // One category of the name is a sure match; two of the same name (two groups) are for the person to look at.
    if (same.length === 1) return pick(same[0]!, "same");
    if (same.length > 1) return pick(same[0]!, "similar");
    const similar = similarCategories(label, kinds, plan)
      .map((p) => byId.get(p.id))
      .filter((c): c is StoredCategory => c !== undefined)
      .sort(order);
    return similar.length > 0 ? pick(similar[0]!, "similar") : none;
  });
  const wanted = new Set(ids);
  return {
    matches,
    named: pool.filter((c) => wanted.has(c.id)).map(named),
    spaceCategories: pool.filter((c) => c.systemKey === null).length,
  };
}
