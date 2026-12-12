import {
  createCategory,
  createGroup,
  type CategoriesDeps,
  type CategoriesTx,
  type Caller,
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
