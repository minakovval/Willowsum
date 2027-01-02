import { useRef, useState, type ReactNode, type RefObject } from "react";
import { useT } from "@willowsum/i18n";
import { Button, Checkbox, IconButton, MoreActions, Popover, type MenuItem } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import type { Category, Tree } from "../../categories/api.ts";
import { DeleteCategoryDialog } from "../../categories/DeleteCategoryDialog.tsx";
import { MergeDialog, NameDialog, type NameTarget } from "../../categories/dialogs.tsx";
import { GroupOrderDialog } from "./GroupOrderDialog.tsx";

/**
 * BUD-02@PoC FR 7, FR 22, FR 23 (owner, 2026-11-21, «3 а»): the actions of a category on the budget screens — the wizard
 * step «Ліміти» and the page «Бюджет» — in one place: «Перейменувати», «Прибрати з бюджету», «Видалити категорію…», and
 * «Додати категорію» with «Нова категорія». The dialogs are the ones of «Налаштування → Категорії» (BUD-01 FR 8, 12):
 * rename (a taken name — «Така назва вже існує»), delete (`DeleteCategoryDialog`: the exact reasons with their counts, or
 * the confirmation «Ліміт N теж буде видалено»; BUD-01 FR 12, FR 13, AC 19, AC 22, AC 23; BUD-02 FR 23, AC 19), merge.
 * «Прибрати з бюджету» is the
 * screen's own (the wizard clears the limit, the page sends it to the server), so it comes in as `onRemove`.
 */
type Open =
  | { readonly kind: "none" }
  | { readonly kind: "name"; readonly target: NameTarget; readonly groupKind?: "expense" | "income" }
  | { readonly kind: "delete"; readonly category: Category }
  | { readonly kind: "merge"; readonly category: Category }
  | { readonly kind: "order" };

export interface CategoryActions {
  readonly rename: (category: Category) => void;
  readonly remove: (category: Category) => void;
  /** «Нова категорія» of a group of expenses. */
  readonly addTo: (groupId: string) => void;
  /** «Нова категорія» of expenses with the group chosen in the dialog. */
  readonly add: () => void;
  /** «Нова категорія доходу». */
  readonly addIncome: () => void;
  /** BUD-02@PoC FR 26: the rename of a group (by its name) and «Порядок груп» of the card. */
  readonly renameGroup: (groupId: string, name: string) => void;
  readonly reorderGroups: () => void;
  readonly dialogs: ReactNode;
}

export function useCategoryActions({
  tree,
  onChanged,
  onCreated,
}: {
  tree: Tree;
  /** A rename, a delete, a merge or a hide went through: read the categories again. */
  onChanged: () => void;
  /** A new category exists (its row is added by the screen). */
  onCreated: (id: string) => void;
}): CategoryActions {
  const [open, setOpen] = useState<Open>({ kind: "none" });
  const close = () => setOpen({ kind: "none" });
  const done = () => {
    close();
    onChanged();
  };
  return {
    rename: (c) => setOpen({ kind: "name", target: { kind: "renameCategory", id: c.id, name: c.name } }),
    remove: (c) => setOpen({ kind: "delete", category: c }),
    addTo: (groupId) =>
      setOpen({ kind: "name", target: { kind: "newCategory", groupId }, groupKind: "expense" }),
    add: () => setOpen({ kind: "name", target: { kind: "newCategory" }, groupKind: "expense" }),
    addIncome: () => setOpen({ kind: "name", target: { kind: "newCategory" }, groupKind: "income" }),
    renameGroup: (id, name) => setOpen({ kind: "name", target: { kind: "renameGroup", id, name } }),
    reorderGroups: () => setOpen({ kind: "order" }),
    dialogs: (
      <>
        <GroupOrderDialog groups={tree.groups} open={open.kind === "order"} onClose={close} onDone={done} />
        <NameDialog
          target={open.kind === "name" ? open.target : null}
          groups={tree.groups}
          groupKind={open.kind === "name" ? open.groupKind : undefined}
          onClose={close}
          onDone={(created) => {
            close();
            if (created) onCreated(created.id);
            else onChanged();
          }}
        />
        <DeleteCategoryDialog
          category={open.kind === "delete" ? open.category : null}
          onClose={close}
          onDone={done}
          onMerge={(c) => setOpen({ kind: "merge", category: c })}
        />
        <MergeDialog
          category={open.kind === "merge" ? open.category : null}
          tree={tree}
          onClose={close}
          onDone={done}
        />
      </>
    ),
  };
}

/** The items of the «…» of a category row; «Прибрати з бюджету» only when the row has something to remove. */
function categoryMenu(
  t: ReturnType<typeof useT>,
  act: {
    readonly mandatory: () => void;
    readonly rename: () => void;
    readonly removeFromBudget: (() => void) | null;
    readonly remove: () => void;
  },
): MenuItem[] {
  const items: MenuItem[] = [
    { id: "mandatory", label: t("categories.action.essential"), icon: "check", onSelect: act.mandatory },
    { id: "rename", label: t("planning.budget.cat.rename"), icon: "edit", onSelect: act.rename },
  ];
  if (act.removeFromBudget)
    items.push({
      id: "unbudget",
      label: t("planning.budget.cat.unbudget"),
      icon: "close",
      onSelect: act.removeFromBudget,
    });
  items.push({
    id: "delete",
    label: t("planning.budget.cat.delete"),
    icon: "trash",
    danger: true,
    onSelect: act.remove,
  });
  return items;
}

/**
 * The «…» («Ще дії: {name}») at the end of a category row (BUD-02@PoC FR 7, FR 22): «Обов'язкова · Перейменувати ·
 * Прибрати з бюджету · Видалити категорію…». «Обов'язкова» opens a small popover from the row (no modal dialog): the
 * attribute belongs to the category of the space (BUD-01), so it is saved on the category.
 */
export function RowMenu({
  category,
  actions,
  removeFromBudget,
  onChanged,
}: {
  category: Category;
  actions: CategoryActions;
  removeFromBudget: (() => void) | null;
  onChanged: () => void;
}) {
  const t = useT();
  const host = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <span className="ws-popover-host" ref={host}>
      <MoreActions
        menuLabel={t("categories.menu.category", { name: category.name })}
        ariaLabel={t("planning.budget.cat.more", { name: category.name })}
        items={categoryMenu(t, {
          mandatory: () => setOpen(true),
          rename: () => actions.rename(category),
          removeFromBudget,
          remove: () => actions.remove(category),
        })}
      />
      <MandatoryPopover
        category={open ? category : null}
        anchor={host}
        onClose={() => setOpen(false)}
        onSaved={() => {
          setOpen(false);
          onChanged();
        }}
      />
    </span>
  );
}

/**
 * BUD-02@PoC FR 21, FR 26 (owner, 2026-12-28): one action has no menu — the name of an income category or of a group is
 * the button that renames it. At rest it reads as plain text; the pencil (its place is kept) shows on hover and focus.
 */
export function NameButton({ name, onRename }: { name: string; onRename: () => void }) {
  const t = useT();
  return (
    <Button
      className="bud-rename"
      variant="quiet"
      icon="edit"
      label={name}
      ariaLabel={t("planning.budget.rename.of", { name })}
      onClick={onRename}
    />
  );
}

/** «Обов'язкова» of a category (BUD-02@PoC FR 7): one checkbox, saved on the category with «Зберегти». */
function MandatoryPopover({
  category,
  anchor,
  onClose,
  onSaved,
}: {
  category: Category | null;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const api = useAuthApi();
  const [value, setValue] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const current = value ?? category?.essential === true;
  const close = () => {
    setValue(null);
    setFailed(false);
    onClose();
  };
  const save = async () => {
    if (!category || busy) return;
    setBusy(true);
    setFailed(false);
    const o = await outcome(
      api.PATCH("/v1/categories/{categoryId}", {
        params: { path: { categoryId: category.id } },
        body: { essential: current },
      }),
    );
    setBusy(false);
    if (o.ok) {
      setValue(null);
      onSaved();
    } else setFailed(true);
  };
  return (
    <Popover
      open={category !== null}
      onClose={close}
      label={t("planning.budget.cat.mandatory.title", { name: category?.name ?? "" })}
      anchor={anchor}
    >
      <form
        className="bud-mandatory"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Checkbox label={t("categories.action.essential")} checked={current} onChange={setValue} />
        {failed ? <p role="alert">{t("categories.error.action")}</p> : null}
        <div className="bud-mandatory-actions">
          <Button label={t("categories.form.cancel")} onClick={close} />
          <Button label={t("categories.form.save")} variant="primary" type="submit" loading={busy} />
        </div>
      </form>
    </Popover>
  );
}

/** BUD-02@PoC FR 26: «+» at the end of a group row, in the column of the row actions. «Поза планом» has none. */
export function GroupAdd({ group, onAdd }: { group: string; onAdd: () => void }) {
  const t = useT();
  return (
    <IconButton
      // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
      icon="plus"
      label={t("planning.budget.group.add", { group })}
      onClick={onAdd}
    />
  );
}
