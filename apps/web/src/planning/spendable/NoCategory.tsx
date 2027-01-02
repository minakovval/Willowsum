import { useCallback, useId, useState } from "react";
import type { ApiClient } from "@willowsum/api-contract";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner, Button, FieldError, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { readCategories, useLoad, type Load, type Payment } from "../../recurring/data.ts";
import { Choice } from "../../recurring/NewRecurringPaymentPage.tsx";
import { recurringEditPath } from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";
import { AppToast } from "../../toast/AppToast.tsx";
import { UNDO_KEYS, useUndoToastKeys } from "../../toast/useUndoToastKeys.ts";

interface Choices {
  readonly payments: ReadonlyMap<string, Payment>;
  readonly categories: readonly { readonly value: string; readonly label: string }[];
  /** The role may change payments (`household.data.write`, not restricted by scope). */
  readonly canEdit: boolean;
}

/** What one save of a category did: said in the message, and what «Відмінити» needs. */
export interface SavedCategory {
  readonly paymentId: string;
  readonly name: string;
  readonly category: string;
  /** The payment's version after the save. */
  readonly version: number;
}

async function loadChoices(api: ApiClient): Promise<Load<Choices>> {
  const [payments, categories, me] = await Promise.all([
    outcome(api.GET("/v1/recurring/payments")),
    readCategories(api),
    outcome(api.GET("/v1/me/permissions")),
  ]);
  if (!payments.ok) return { state: "error", failure: payments };
  if (!categories.ok) return { state: "error", failure: categories };
  if (!me.ok) return { state: "error", failure: me };
  return {
    state: "ready",
    data: {
      payments: new Map(payments.data.items.map((p) => [p.id, p])),
      categories: [...categories.data.values()]
        .filter((c) => c.kind === "expense" && !c.hidden)
        .map((c) => ({ value: c.id, label: c.name })),
      canEdit: !me.data.scoped && me.data.permissions.includes("household.data.write"),
    },
  };
}

/**
 * BUD-03@poc FR 8, AC14: the unpaid regular payments without a category — the sum may be too low (such a payment is held
 * beside a mandatory category's rest), and each takes its category right here, by «Змінити платіж» with the category
 * alone (BUD-07 FR 23).
 */
export function NoCategory({
  paymentIds,
  onSaved,
}: {
  paymentIds: readonly string[];
  onSaved: (saved: SavedCategory) => void;
}) {
  const { t } = useI18n();
  const { result, reload } = useLoad(loadChoices);
  const data = result.state === "ready" ? result.data : null;
  const [chosen, setChosen] = useState<Readonly<Record<string, string>>>({});
  const hintId = useId();
  // A payment changed to an income keeps its older expense charge: it takes no expense category, so none is asked.
  const asked = paymentIds.filter((id) => data?.payments.get(id)?.type !== "income");
  const missing = data?.canEdit === true && asked.some((id) => data.payments.has(id) && !chosen[id]);
  if (data !== null && asked.length === 0) return null;
  return (
    <Banner
      tone="warning"
      inline
      title={t("planning.spend.noCategory.title")}
      text={t("planning.spend.noCategory.text")}
    >
      {result.state === "loading" ? (
        <Skeleton variant="text" lines={1} />
      ) : data === null ? (
        <div className="bud-spend-nocat">
          <p>{t("planning.spend.noCategory.loadError")}</p>
          <Button
            variant="secondary"
            size="sm"
            label={t("planning.spend.noCategory.retry")}
            onClick={reload}
          />
        </div>
      ) : (
        <>
          {asked.map((id) => {
            const payment = data.payments.get(id);
            return payment && data.canEdit ? (
              <PaymentCategory
                key={id}
                payment={payment}
                categories={data.categories}
                categoryId={chosen[id] ?? ""}
                onChoose={(categoryId) => setChosen((c) => ({ ...c, [id]: categoryId }))}
                hintId={hintId}
                onSaved={onSaved}
                onStale={reload}
              />
            ) : (
              <p key={id}>{payment?.name ?? t("planning.spend.item.payment")}</p>
            );
          })}
          {missing ? (
            <p id={hintId} className="ws-muted bud-spend-nocat-hint">
              {t("planning.spend.noCategory.missing")}
            </p>
          ) : null}
        </>
      )}
    </Banner>
  );
}

function PaymentCategory({
  payment,
  categories,
  categoryId,
  onChoose,
  hintId,
  onSaved,
  onStale,
}: {
  payment: Payment;
  categories: Choices["categories"];
  categoryId: string;
  onChoose: (categoryId: string) => void;
  /** The block's one line that says what «Зберегти» waits for. */
  hintId: string;
  onSaved: (saved: SavedCategory) => void;
  onStale: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const save = useCallback(async () => {
    setSaving(true);
    setError(null);
    const o = await outcome(
      api.PATCH("/v1/recurring/payments/{paymentId}", {
        params: { path: { paymentId: payment.id } },
        body: { categoryId, version: payment.version },
      }),
    );
    setSaving(false);
    if (o.ok) {
      const category = categories.find((c) => c.value === categoryId)?.label ?? "";
      return onSaved({ paymentId: payment.id, name: payment.name, category, version: o.data.version });
    }
    // Saved elsewhere meanwhile: read the payment's version anew, the choice stays for the next try.
    const stale = o.kind === "problem" && o.problem.code === "VERSION_CONFLICT";
    setError(stale ? "planning.spend.noCategory.conflict" : "planning.spend.noCategory.saveError");
    if (stale) onStale();
  }, [api, payment, categories, categoryId, onSaved, onStale]);
  return (
    <div className="bud-spend-nocat">
      <Choice
        label={t("planning.spend.noCategory.label", { name: payment.name })}
        value={categoryId}
        onChange={onChoose}
        none={t("planning.spend.noCategory.none")}
        options={categories}
      />
      <Button
        variant="secondary"
        size="sm"
        label={t("planning.spend.noCategory.save")}
        ariaLabel={`${t("planning.spend.noCategory.save")}: ${payment.name}`}
        loading={saving}
        disabled={categoryId === ""}
        describedBy={categoryId === "" ? hintId : undefined}
        onClick={() => void save()}
      />
      {error ? (
        <FieldError alert>
          {t(error)}{" "}
          <a href={hrefFor(recurringEditPath(payment.id))}>{t("planning.spend.noCategory.open")}</a>
        </FieldError>
      ) : null}
    </div>
  );
}

/**
 * CMP-20: the result of a save — which payment got which category — with «Відмінити», which puts the payment back
 * without a category. Outside the breakdown: it stays when the breakdown closes.
 */
export function SavedToast({
  saved,
  onDone,
  onUndone,
}: {
  saved: SavedCategory;
  onDone: () => void;
  onUndone: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [state, setState] = useState<"saved" | "undoing" | "failed" | "conflict">("saved");
  // Ctrl/Cmd+Z and F6: the keyboard path to «Відмінити», as in every undo message.
  const { actionRef, giveFocusBack } = useUndoToastKeys(state === "saved");
  const undo = async () => {
    setState("undoing");
    const o = await outcome(
      api.PATCH("/v1/recurring/payments/{paymentId}", {
        params: { path: { paymentId: saved.paymentId } },
        body: { categoryId: null, version: saved.version },
      }),
    );
    // Changed elsewhere since the save: a repeat would be refused again, or would undo the other change.
    if (!o.ok)
      return setState(o.kind === "problem" && o.problem.code === "VERSION_CONFLICT" ? "conflict" : "failed");
    onDone();
    onUndone();
  };
  if (state === "undoing") return null;
  const conflict = state === "conflict";
  const failed = state === "failed" || conflict;
  const openPayment = () => {
    window.location.hash = hrefFor(recurringEditPath(saved.paymentId));
    onDone();
  };
  return (
    <AppToast
      tone={failed ? "error" : "success"}
      text={
        conflict
          ? t("planning.spend.noCategory.undoConflict", { name: saved.name })
          : failed
            ? t("planning.spend.noCategory.undoError", { name: saved.name })
            : t("planning.spend.noCategory.saved", { name: saved.name, category: saved.category })
      }
      action={
        conflict
          ? { label: t("planning.spend.noCategory.open"), onAction: openPayment }
          : {
              label: t(failed ? "planning.spend.noCategory.retry" : "planning.spend.noCategory.undo"),
              onAction: () => void undo(),
            }
      }
      closeLabel={t("shell.close")}
      onDismiss={() => {
        giveFocusBack();
        onDone();
      }}
      actionRef={actionRef}
      {...(conflict ? {} : { actionKeys: UNDO_KEYS })}
    />
  );
}
