import { useCallback, useRef, useState } from "react";
import type { ApiClient } from "@willowsum/api-contract";
import { useI18n, type Locale } from "@willowsum/i18n";
import { EmptyState, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { AppLayout } from "../pages/AppLayout.tsx";
import { ChildHeader } from "../pages/SectionPage.tsx";
import { recurringEditIdOf, RECURRING, type ChildDef } from "../routing/routes.ts";
import { hrefFor, useHashPath } from "../routing/useHashPath.ts";
import { WithSpaceToday } from "../space/today.tsx";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { loadFormChoices, useLoad, type FormChoices, type Load, type Payment } from "./data.ts";
import { LoadError } from "./LoadError.tsx";
import { leaveNotice } from "./notice.ts";
import { PaymentForm, type Changes, type SaveFailure, type Values } from "./NewRecurringPaymentPage.tsx";

interface EditData {
  /** `null`: there is no such payment. */
  readonly payment: Payment | null;
  readonly choices: FormChoices;
}

const readPayment = (api: ApiClient, paymentId: string) =>
  outcome(api.GET("/v1/recurring/payments/{paymentId}", { params: { path: { paymentId } } }));

/** The shown amount as the form writes it, never grouped: «1250,00» in Ukrainian, «1250.00» in English. */
function amountField(locale: Locale, amount: string): string {
  const [whole = "0", fraction = ""] = amount.split(".");
  return `${whole}${locale === "uk" ? "," : "."}${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
}

function valuesOf(p: Payment, locale: Locale): Values {
  return {
    name: p.name,
    amount: amountField(locale, p.expectedAmount.amount),
    currency: p.expectedAmount.currency,
    frequency: p.frequency,
    anchorDate: p.anchorDate,
    type: p.type,
    categoryId: p.categoryId ?? "",
    accountId: p.accountId ?? "",
    endDate: p.endDate ?? "",
    subscription: p.subscription,
    variable: p.variable,
  };
}

/** BUD-07@PoC FR 23: «Планування › Регулярні платежі › Змінити платіж «…»». */
export function EditRecurringPaymentPage({ child, today }: { child: ChildDef; today?: string }) {
  const paymentId = recurringEditIdOf(useHashPath()) ?? "";
  return <EditPage key={paymentId} child={child} paymentId={paymentId} today={today} />;
}

function EditPage({
  child,
  paymentId,
  today,
}: {
  child: ChildDef;
  paymentId: string;
  today: string | undefined;
}) {
  const { t } = useI18n();
  const load = useCallback(
    async (api: ApiClient): Promise<Load<EditData>> => {
      const [payment, choices] = await Promise.all([readPayment(api, paymentId), loadFormChoices(api)]);
      if (choices.state !== "ready") return choices;
      const gone = !payment.ok && payment.kind === "problem" && payment.problem.status === 404;
      if (!payment.ok && !gone) return { state: "error", failure: payment };
      return { state: "ready", data: { payment: payment.ok ? payment.data : null, choices: choices.data } };
    },
    [paymentId],
  );
  const { result, reload } = useLoad(load);
  // The name as last read (a conflict may bring another one); typing does not rename the heading.
  const [reread, setReread] = useState<string | null>(null);
  const name = reread ?? (result.state === "ready" ? result.data.payment?.name : undefined);
  const title = name === undefined ? t(child.title) : t("recurring.edit.title", { name });
  useDocumentTitle(title);
  return (
    <AppLayout sectionId={RECURRING.sectionId} pageId={RECURRING.id}>
      <ChildHeader child={child} title={title} />
      <section className="ws-card rec-card rec-form-card">
        {result.state === "error" ? (
          <LoadError failure={result.failure} onRetry={reload} titleKey="recurring.edit.error.title" />
        ) : result.state === "loading" ? (
          <Skeleton variant="text" lines={6} />
        ) : result.data.payment === null ? (
          <EmptyState
            icon="recurring"
            title={t("recurring.edit.notFound.title")}
            text={t("recurring.edit.notFound.text")}
            primary={{ label: t("recurring.edit.notFound.back"), href: hrefFor(RECURRING.path) }}
          />
        ) : (
          <EditForm
            payment={result.data.payment}
            choices={result.data.choices}
            today={today}
            onRead={setReread}
          />
        )}
      </section>
    </AppLayout>
  );
}

function EditForm({
  payment,
  choices,
  today,
  onRead,
}: {
  payment: Payment;
  choices: FormChoices;
  today: string | undefined;
  onRead: (name: string) => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  // Read with the values the form holds: the server refuses a change of a payment saved since (409).
  const version = useRef(payment.version);
  const send = (changes: Changes) =>
    outcome(
      api.PATCH("/v1/recurring/payments/{paymentId}", {
        params: { path: { paymentId: payment.id } },
        body: { ...changes, version: version.current },
      }),
    );
  const reread = async (): Promise<Values | SaveFailure> => {
    const o = await readPayment(api, payment.id);
    if (!o.ok) return o;
    version.current = o.data.version;
    onRead(o.data.name);
    return valuesOf(o.data, locale);
  };
  return (
    <WithSpaceToday today={today}>
      {(day) => (
        <PaymentForm
          today={day}
          choices={choices}
          start={() => valuesOf(payment, locale)}
          send={send}
          edit={{ reread }}
          onSaved={(changed, name) => {
            if (changed) leaveNotice(t("recurring.notice.changed", { name }));
            window.location.assign(hrefFor(RECURRING.path));
          }}
        />
      )}
    </WithSpaceToday>
  );
}
