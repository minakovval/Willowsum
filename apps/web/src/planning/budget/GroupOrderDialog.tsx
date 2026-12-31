import { useLayoutEffect, useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { GuardedDialog, IconButton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import type { Tree } from "../../categories/api.ts";

/** The key the API uses for «Поза планом»: it ends the list and changes nothing (BUD-02@PoC FR 26). */
const OUTSIDE_PLAN = "outside-plan";

/**
 * BUD-02@PoC FR 26, AC 27, AC 28: «Змінити порядок» — the groups of expenses with «Вгору» / «Вниз» (a keyboard way, no
 * dragging), «Поза планом» last and without buttons, so nothing can be put after it. «Зберегти» sends the whole list
 * (`PUT /v1/category-groups/order`); a failure stays in the dialog and the order on the screen is not changed.
 */
export function GroupOrderDialog({
  groups,
  open,
  onClose,
  onDone,
}: {
  groups: Tree["groups"];
  open: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  if (!open) return null;
  return <GroupOrderForm groups={groups} onClose={onClose} onDone={onDone} />;
}

function GroupOrderForm({
  groups,
  onClose,
  onDone,
}: {
  groups: Tree["groups"];
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const api = useAuthApi();
  const [order, setOrder] = useState(() => groups.filter((g) => g.kind === "expense"));
  const [initial] = useState(() => order.map((g) => g.id).join());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // A moved row is re-inserted in the DOM, and a browser drops the focus of a node it moves: give it back to the button pressed.
  const list = useRef<HTMLOListElement>(null);
  const [pressed, setPressed] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (pressed) list.current?.querySelector<HTMLElement>(`[data-move="${pressed}"]`)?.focus();
  }, [pressed, order]);
  const move = (index: number, by: -1 | 1) => {
    setPressed(`${order[index]!.id}:${by}`);
    setOrder((list) => {
      const next = [...list];
      const [item] = next.splice(index, 1);
      next.splice(index + by, 0, item!);
      return next;
    });
  };
  const save = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    const o = await outcome(
      api.PUT("/v1/category-groups/order", { body: { groupIds: [...order.map((g) => g.id), OUTSIDE_PLAN] } }),
    );
    setBusy(false);
    if (o.ok) onDone();
    else setFailed(true);
  };
  return (
    <GuardedDialog
      unsaved={{
        dirty: order.map((g) => g.id).join() !== initial,
        canSave: true,
        subject: "groupOrder",
        busyLabel: t("categories.form.saving"),
        onSave: () => void save(),
      }}
      open
      onClose={onClose}
      title={t("planning.budget.group.reorder.title")}
      text={t("planning.budget.group.reorder.text")}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={failed ? <p>{t("categories.error.action")}</p> : undefined}
      actions={[
        { label: t("categories.form.cancel"), onClick: onClose, variant: "quiet" },
        {
          label: t("categories.form.save"),
          onClick: () => void save(),
          variant: "primary",
          busyLabel: t("categories.form.saving"),
        },
      ]}
      bar="form"
    >
      <ol className="bud-group-order" ref={list}>
        {order.map((g, i) => (
          <li key={g.id}>
            <span>{g.name}</span>
            <span className="bud-group-order-buttons">
              <IconButton
                icon="chevron-up"
                data-move={`${g.id}:-1`}
                label={t("planning.budget.group.reorder.up", { group: g.name })}
                aria-disabled={i === 0 ? true : undefined}
                onClick={() => (i === 0 ? undefined : move(i, -1))}
              />
              <IconButton
                icon="chevron-down"
                data-move={`${g.id}:1`}
                label={t("planning.budget.group.reorder.down", { group: g.name })}
                aria-disabled={i === order.length - 1 ? true : undefined}
                onClick={() => (i === order.length - 1 ? undefined : move(i, 1))}
              />
            </span>
          </li>
        ))}
        <li>
          <span>{t("planning.budget.group.reorder.outside")}</span>
        </li>
      </ol>
    </GuardedDialog>
  );
}
