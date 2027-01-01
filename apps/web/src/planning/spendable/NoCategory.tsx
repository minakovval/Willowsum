import { useCallback, useState } from "react";
import type { ApiClient } from "@willowsum/api-contract";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner, Button, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { loadCategories, useLoad, type Load, type Payment } from "../../recurring/data.ts";
import { Choice } from "../../recurring/NewRecurringPaymentPage.tsx";
import { recurringEditPath } from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";

interface Choices {
  readonly payments: ReadonlyMap<string, Payment>;
  readonly categories: readonly { readonly value: string; readonly label: string }[];
  /** The role may change payments (`household.data.write`, not restricted by scope). */
  readonly canEdit: boolean;
}

async function loadChoices(api: ApiClient): Promise<Load<Choices>> {
  const [payments, categories, me] = await Promise.all([
    outcome(api.GET("/v1/recurring/payments")),
    loadCategories(api),
    outcome(api.GET("/v1/me/permissions")),
  ]);
  if (!payments.ok) return { state: "error", failure: payments };
  if (!me.ok) return { state: "error", failure: me };
  return {
    state: "ready",
    data: {
      payments: new Map(payments.data.items.map((p) => [p.id, p])),
      categories: [...categories.values()]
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
export function NoCategory({ paymentIds, onSaved }: { paymentIds: readonly string[]; onSaved: () => void }) {
  const { t } = useI18n();
  const { result, reload } = useLoad(loadChoices);
  const data = result.state === "ready" ? result.data : null;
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
        paymentIds.map((id) => {
          const payment = data.payments.get(id);
          return payment && data.canEdit ? (
            <PaymentCategory
              key={id}
              payment={payment}
              categories={data.categories}
              onSaved={onSaved}
              onStale={reload}
            />
          ) : (
            <p key={id}>{payment?.name ?? t("planning.spend.item.payment")}</p>
          );
        })
      )}
    </Banner>
  );
}

function PaymentCategory({
  payment,
  categories,
  onSaved,
  onStale,
}: {
  payment: Payment;
  categories: Choices["categories"];
  onSaved: () => void;
  onStale: () => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [categoryId, setCategoryId] = useState("");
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
    if (o.ok) return onSaved();
    // Saved elsewhere meanwhile: read the payment's version anew, the choice stays for the next try.
    const stale = o.kind === "problem" && o.problem.code === "VERSION_CONFLICT";
    setError(stale ? "planning.spend.noCategory.conflict" : "planning.spend.noCategory.saveError");
    if (stale) onStale();
  }, [api, payment, categoryId, onSaved, onStale]);
  return (
    <div className="bud-spend-nocat">
      <Choice
        label={t("planning.spend.noCategory.label", { name: payment.name })}
        value={categoryId}
        onChange={setCategoryId}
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
        onClick={() => void save()}
      />
      {error ? (
        <p role="alert">
          {t(error)}{" "}
          <a href={hrefFor(recurringEditPath(payment.id))}>{t("planning.spend.noCategory.open")}</a>
        </p>
      ) : null}
    </div>
  );
}
