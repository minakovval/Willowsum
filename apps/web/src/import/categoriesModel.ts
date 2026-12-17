import type { Translate } from "@willowsum/i18n";
import type { SearchGroup } from "@willowsum/ui";
import type { CategoryItem, CategoryTree, FileCategories, FileCategoryDecision } from "./categoriesApi.ts";

/**
 * IMP-08@main-flows FR 9–11 (G15 part 2): the pure part of the step «Категорії». What a row does is the person's
 * decision, or — until there is one — the system's suggestion; the match, the counts and the duplicates are the API's
 * (the screen computes none of them). Pure: no request, no money.
 */

/** The group a new category goes to until the person picks one: a new group of this name (FR 10 «група — підказка системи»). */
export const DEFAULT_NEW_GROUP_TYPE = "expense" as const;
/** The decision requests take at most this many decisions. */
export const MAX_DECISIONS = 200;

export type Kind = "existing" | "transfer" | "new" | "skip";

/** What the row will do: the decision, else the suggestion. A map with no category left (it was removed) is `lost`. */
export type Effective =
  | {
      readonly action: "map";
      readonly category: {
        readonly categoryId: string;
        readonly name: string;
        readonly groupName: string;
      } | null;
    }
  | {
      readonly action: "create";
      readonly name: string;
      readonly groupId: string | null;
      readonly newGroup: { name: string; type: "expense" | "income" } | null;
    }
  | { readonly action: "skip" };

export function effectiveOf(item: CategoryItem): Effective {
  const d = item.decision;
  if (d) return d;
  const s = item.suggestion;
  if (s.action === "map") return { action: "map", category: s.category };
  return { action: "create", name: s.name, groupId: null, newGroup: null };
}

export function kindOf(item: CategoryItem): Kind {
  const e = effectiveOf(item);
  if (e.action === "skip") return "skip";
  if (e.action === "create") return "new";
  return item.transfer ? "transfer" : "existing";
}

/** The pills over the table: the state of a row, `check` — the names the system found only alike (FR 11). */
export type Filter = "all" | "check" | "existing" | "new" | "transfer" | "skip";
export const FILTERS: readonly Filter[] = ["all", "check", "existing", "new", "transfer", "skip"];

export function matches(item: CategoryItem, filter: Filter): boolean {
  if (filter === "all") return true;
  if (filter === "check") return item.status === "similar";
  return kindOf(item) === filter;
}

export const countOf = (items: readonly CategoryItem[], filter: Filter): number =>
  items.filter((i) => matches(i, filter)).length;

/** The value of the picker for a row: the category it maps to, a new one, or none. */
export function pickerValue(item: CategoryItem): string {
  const e = effectiveOf(item);
  if (e.action === "skip") return "skip";
  if (e.action === "create") return "new";
  return e.category ? `map:${e.category.categoryId}` : "";
}

/** FR 10: the name a new category is made under — the file's label until the person renames it. */
export const newNameOf = (item: CategoryItem): string => {
  const e = effectiveOf(item);
  return e.action === "create" ? e.name : item.label;
};

/** Rows the step cannot go on with: a name that is made twice or already exists (FR 9), a mapping to a category that is gone. */
export function problemsOf(items: readonly CategoryItem[]): number {
  return items.filter((i) => i.duplicate !== null || pickerValue(i) === "").length;
}

/** The first transfer category of the tree (the system one), for «Переказ між рахунками» at the end of the picker. */
export function transferOf(tree: CategoryTree): { id: string; name: string } | null {
  for (const g of tree.groups)
    for (const c of g.categories) if (c.systemKey === "transfer") return { id: c.id, name: c.name };
  return null;
}

/**
 * FR 10: the picker of a row — the categories alike the file's one first, then all categories by their groups, at the
 * end the transfer, «без категорії» and the new category with the file's name.
 */
export function groupsFor(
  t: Translate,
  tree: CategoryTree,
  item: CategoryItem,
  newName: string,
): SearchGroup[] {
  const out: SearchGroup[] = [];
  const s = item.suggestion;
  const like = s.action === "map" && item.status === "similar" ? s.category : null;
  if (like)
    out.push({
      id: "like",
      title: t("importCat.picker.like"),
      options: [{ value: `map:${like.categoryId}`, label: like.name, secondary: like.groupName }],
    });
  for (const g of tree.groups) {
    if (g.kind === "service") continue;
    const options = g.categories
      .filter((c) => !c.hidden && c.kind !== "service" && c.id !== like?.categoryId)
      .map((c) => ({ value: `map:${c.id}`, label: c.name }));
    if (options.length > 0) out.push({ id: g.id, title: g.name, options });
  }
  const transfer = transferOf(tree);
  out.push({
    id: "last",
    title: "",
    options: [
      ...(transfer ? [{ value: `map:${transfer.id}`, label: t("importCat.picker.transfer") }] : []),
      { value: "skip", label: t("importCat.picker.skip") },
      { value: "new", label: t("importCat.picker.new", { name: newName }) },
    ],
  });
  return out;
}

/** The groups of the space a new category can go to (FR 10), by their order. */
export const groupChoices = (
  tree: CategoryTree,
): { id: string; name: string; type: "expense" | "income" }[] =>
  tree.groups.flatMap((g) => (g.kind === "service" ? [] : [{ id: g.id, name: g.name, type: g.kind }]));

/** The decision for a row that was not decided yet: what the system suggests, saved at once (nothing is made before «Застосувати»). */
export function defaultsOf(fileId: string, list: FileCategories, groupName: string): FileCategoryDecision[] {
  if (list.mode === "none") return [];
  return list.items.flatMap((i): FileCategoryDecision[] => {
    if (i.decision !== null) return [];
    const s = i.suggestion;
    if (s.action === "map")
      return [
        { kind: "file-category", fileId, value: i.label, action: "map", categoryId: s.category.categoryId },
      ];
    return [
      {
        kind: "file-category",
        fileId,
        value: i.label,
        action: "create",
        name: s.name,
        newGroup: { name: groupName, type: DEFAULT_NEW_GROUP_TYPE },
      },
    ];
  });
}

export const chunks = <T>(all: readonly T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < all.length; i += size) out.push(all.slice(i, i + size));
  return out;
};
