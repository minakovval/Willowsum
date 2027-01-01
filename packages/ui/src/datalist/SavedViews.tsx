import { useState } from "react";
import { useT } from "@willowsum/i18n";
import { Badge } from "../badge/Badge.tsx";
import { Button } from "../button/Button.tsx";
import { ConfirmDialog } from "../dialog/ConfirmDialog.tsx";
import { GuardedDialog } from "../dialog/GuardedDialog.tsx";
import { Field } from "../field/Field.tsx";
import { Icon } from "../icons/Icon.tsx";
import { MenuButton, type MenuItem } from "../shell/MenuButton.tsx";
import { RowActions } from "../shell/MoreActions.tsx";
import type { DataListState } from "./dataListModel.ts";
import { overLimit } from "../field/graphemes.ts";

/** A saved view as the list needs it: the name, the state it keeps and whether it opens by default. */
export interface SavedViewItem {
  id: string;
  name: string;
  isDefault: boolean;
  state: DataListState;
}

/** `taken` — the name is in use (409), `limit` — too many views (422), `error` — anything else. */
export type SaveResult = "ok" | "taken" | "limit" | "error";

/** What the list asks of the store of views (DAT-01@accounts FR 7); the web app implements it on `/v1/saved-views`. */
export interface SavedViewsController {
  views: readonly SavedViewItem[];
  /** The view whose state the list started from; the badge compares against it. */
  active: SavedViewItem | null;
  onApply: (view: SavedViewItem) => void;
  onSave: (name: string, state: DataListState) => Promise<SaveResult>;
  onUpdate: (id: string, state: DataListState) => Promise<SaveResult>;
  onRename: (id: string, name: string) => Promise<SaveResult>;
  onDefault: (id: string) => Promise<SaveResult>;
  onDelete: (id: string) => Promise<SaveResult>;
}

type Dialogs =
  { kind: "save" } | { kind: "rename"; view: SavedViewItem } | { kind: "delete"; view: SavedViewItem };
const NAME_MAX = 60;

/**
 * DAT-01@accounts FR 7, AC1, CMP-32@PoC AC2: the menu «Збережені вигляди», the name of the view that is open, the badge
 * «Незбережені зміни» with the action «Зберегти вигляд» while the state differs from the view, and the actions of the
 * open view (save the changes, make it the default, rename, delete). One dialog at a time.
 */
export function SavedViewsBar({
  controller: c,
  state,
  unsaved,
}: {
  controller: SavedViewsController;
  state: DataListState;
  unsaved: boolean;
}) {
  const t = useT();
  const [dialog, setDialog] = useState<Dialogs | null>(null);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState("");

  const open = (next: Dialogs) => {
    setName(next.kind === "rename" ? next.view.name : "");
    setProblem(null);
    setDialog(next);
  };
  const close = () => {
    setDialog(null);
  };
  const fail = (r: Exclude<SaveResult, "ok">) =>
    setProblem(
      t(
        r === "taken"
          ? "datalist.views.taken"
          : r === "limit"
            ? "datalist.views.limit"
            : "datalist.views.error",
      ),
    );
  const run = async (job: () => Promise<SaveResult>, done: string) => {
    setBusy(true);
    const result = await job();
    setBusy(false);
    if (result === "ok") {
      setSaid(done);
      close();
    } else fail(result);
  };
  const trimmed = name.trim();
  const active = c.active;

  const menu: MenuItem[] = c.views.map((v) => ({
    id: v.id,
    label: v.isDefault ? t("datalist.views.defaultName", { name: v.name }) : v.name,
    icon: "table" as const,
    selected: active?.id === v.id,
    onSelect: () => c.onApply(v),
  }));
  const own: MenuItem[] = active
    ? [
        ...(unsaved
          ? [
              {
                id: "update",
                label: t("datalist.views.update"),
                icon: "check" as const,
                onSelect: () =>
                  void run(
                    () => c.onUpdate(active.id, state),
                    t("datalist.views.saved", { name: active.name }),
                  ),
              },
            ]
          : []),
        ...(active.isDefault
          ? []
          : [
              {
                id: "default",
                label: t("datalist.views.makeDefault"),
                icon: "star" as const,
                onSelect: () =>
                  void run(
                    () => c.onDefault(active.id),
                    t("datalist.views.nowDefault", { name: active.name }),
                  ),
              },
            ]),
        {
          id: "rename",
          label: t("datalist.views.rename"),
          icon: "edit" as const,
          onSelect: () => open({ kind: "rename", view: active }),
        },
        {
          id: "delete",
          label: t("datalist.views.delete"),
          icon: "trash" as const,
          danger: true,
          separator: true,
          onSelect: () => open({ kind: "delete", view: active }),
        },
      ]
    : [];

  const submit = () => {
    // DS-05@PoC FR 12: a longer name is kept whole, and not sent; the field says by how much to shorten it.
    if (overLimit(trimmed, NAME_MAX) > 0) return;
    if (dialog?.kind === "save")
      void run(() => c.onSave(trimmed, state), t("datalist.views.saved", { name: trimmed }));
    else if (dialog?.kind === "rename")
      void run(() => c.onRename(dialog.view.id, trimmed), t("datalist.views.renamed", { name: trimmed }));
  };
  const named = dialog?.kind === "save" || dialog?.kind === "rename";

  return (
    <div className="ws-saved-views" role="group" aria-label={t("datalist.views.label")}>
      <MenuButton
        menuLabel={t("datalist.views.menu")}
        placement="down"
        className="ws-button ws-button-with-icon"
        items={
          menu.length > 0
            ? menu
            : [
                {
                  id: "none",
                  label: t("datalist.views.none"),
                  icon: "info" as const,
                  onSelect: () => undefined,
                },
              ]
        }
      >
        <Icon name="list" size={16} />
        {t("datalist.views.menu")}
      </MenuButton>
      {active ? <span className="ws-saved-views__name">{active.name}</span> : null}
      {unsaved ? <Badge tone="attention" label={t("datalist.views.unsaved")} /> : null}
      {unsaved ? (
        <Button variant="quiet" label={t("datalist.views.save")} onClick={() => open({ kind: "save" })} />
      ) : null}
      {own.length > 0 ? <RowActions items={own} look="icon" /> : null}
      <span className="ws-visually-hidden" role="status">
        {said}
      </span>
      <GuardedDialog
        unsaved={{
          dirty: name !== (dialog?.kind === "rename" ? dialog.view.name : ""),
          canSave: trimmed !== "",
          subject: "viewName",
          onSave: submit,
        }}
        open={named}
        onClose={close}
        title={t(dialog?.kind === "rename" ? "datalist.views.renameTitle" : "datalist.views.saveTitle")}
        closeLabel={t("shell.close")}
        busy={busy}
        error={problem ? problem : undefined}
        actions={[
          { label: t("dialog.form.cancel"), onClick: close, variant: "secondary" },
          {
            label: t(dialog?.kind === "rename" ? "datalist.views.renameAction" : "datalist.views.save"),
            onClick: submit,
            variant: "primary",
            disabled: trimmed === "",
          },
        ]}
      >
        <Field
          label={t("datalist.views.name")}
          value={name}
          onChange={setName}
          maxLength={NAME_MAX}
          counter
          required
          placeholder={t("datalist.views.namePlaceholder")}
        />
      </GuardedDialog>
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        onClose={close}
        closeLabel={t("shell.close")}
        title={t("datalist.views.deleteTitle", { name: dialog?.kind === "delete" ? dialog.view.name : "" })}
        text={t("datalist.views.deleteText")}
        cancelLabel={t("dialog.form.cancel")}
        confirmLabel={t("datalist.views.deleteConfirm")}
        busy={busy}
        error={problem ? problem : undefined}
        onConfirm={() => {
          if (dialog?.kind === "delete") {
            const view = dialog.view;
            void run(() => c.onDelete(view.id), t("datalist.views.deleted", { name: view.name }));
          }
        }}
      />
    </div>
  );
}
