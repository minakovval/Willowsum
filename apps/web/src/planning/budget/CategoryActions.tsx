import { useRef, useState, type ReactNode, type RefObject } from "react";
import { useT } from "@willowsum/i18n";
import { Button, Checkbox, Icon, MenuButton, Popover, type MenuItem } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import type { Category, Tree } from "../../categories/api.ts";
import { DeleteCategoryDialog } from "../../categories/DeleteCategoryDialog.tsx";
import { MergeDialog, NameDialog, type NameTarget } from "../../categories/dialogs.tsx";
import { GroupOrderDialog } from "./GroupOrderDialog.tsx";

/**
 * BUD-02@PoC FR 7, FR 22, FR 23 (owner, 2026-11-21, «3 а»): the actions of a category on the budget screens — the wizard
 * step «Ліміти» and the page «Бюджет» — in one place: «Перейменувати», «Прибрати з бюджету», «Видалити категорію…», and
 * «Додати категорію» with «Нова категорія…». The dialogs are the ones of «Налаштування → Категорії» (BUD-01 FR 8, 12):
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
  /** «Нова категорія…» of a group of expenses. */
  readonly addTo: (groupId: string) => void;
  /** «Нова категорія доходу…». */
  readonly addIncome: () => void;
  /** BUD-02@PoC FR 26: «Перейменувати групу» and «Змінити порядок» of the group menu. */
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
      <MenuButton
        menuLabel={t("categories.menu.category", { name: category.name })}
        ariaLabel={t("planning.budget.cat.more", { name: category.name })}
        title={t("categories.more")}
        placement="down"
        align="end"
        className="ws-icon-button"
        items={categoryMenu(t, {
          mandatory: () => setOpen(true),
          rename: () => actions.rename(category),
          removeFromBudget,
          remove: () => actions.remove(category),
        })}
      >
        <Icon name="more" size={16} inButton />
      </MenuButton>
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
 * The «…» («Ще дії: {name}») of an income category row — in the wizard's «План доходу» and in the card «Дохід»
 * (BUD-02@PoC FR 21, owner, 2026-11-26): one item, «Перейменувати», the same rename as of an expense category.
 */
export function IncomeRowMenu({ category, actions }: { category: Category; actions: CategoryActions }) {
  const t = useT();
  return (
    <MenuButton
      menuLabel={t("categories.menu.category", { name: category.name })}
      ariaLabel={t("planning.budget.cat.more", { name: category.name })}
      title={t("categories.more")}
      placement="down"
      align="end"
      className="ws-icon-button"
      items={[
        {
          id: "rename",
          label: t("planning.budget.cat.rename"),
          icon: "edit",
          onSelect: () => actions.rename(category),
        },
      ]}
    >
      <Icon name="more" size={16} inButton />
    </MenuButton>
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

/**
 * The «…» («Ще дії: {group}») of a group heading (CMP-01 / DS-01 «Рідкі дії з групою»): «Додати категорію», and
 * «Перейменувати групу» and «Змінити порядок» (BUD-02@PoC FR 26) when the screen passes them. «Поза планом» has no menu.
 */
export function GroupMenu({
  group,
  onAdd,
  onRename,
  onReorder,
}: {
  group: string;
  onAdd: () => void;
  onRename?: (() => void) | undefined;
  onReorder?: (() => void) | undefined;
}) {
  const t = useT();
  const items: MenuItem[] = [
    {
      id: "add",
      label: t("planning.budget.cat.add"),
      // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
      icon: "plus",
      onSelect: onAdd,
    },
  ];
  if (onRename)
    items.push({ id: "rename", label: t("planning.budget.group.rename"), icon: "edit", onSelect: onRename });
  if (onReorder)
    items.push({
      id: "reorder",
      label: t("planning.budget.group.reorder"),
      icon: "chevrons-up-down",
      onSelect: onReorder,
    });
  return (
    <MenuButton
      menuLabel={t("planning.budget.group.menu", { group })}
      ariaLabel={t("planning.budget.group.more", { group })}
      title={t("categories.more")}
      placement="down"
      align="end"
      className="ws-icon-button"
      items={items}
    >
      <Icon name="more" size={20} inButton />
    </MenuButton>
  );
}
