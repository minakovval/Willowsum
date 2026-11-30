import { useEffect, useState } from "react";
import { formatLocaleOf, useI18n, type MessageKey } from "@willowsum/i18n";
import { Dialog, Field, Segmented } from "@willowsum/ui";
import { outcome } from "../auth/api.ts";
import { useAuthApi } from "../auth/api.ts";
import { failureOf } from "../auth/failure.ts";
import { changeFailure, type Transaction } from "./api.ts";
import { CounterpartyField } from "./NewTransactionDialog.tsx";
import type { Merchant } from "./newTransaction.ts";
import { editBody, EDIT_DESCRIPTION_MAX, typeChoices, type EditType } from "./edit.ts";

const COUNT_FORMS = ["one", "few", "many", "other"] as const;

/**
 * FIN-03@PoC FR 37, AC32 (owner decision 2026-11-26; canvas S-047, texts «Редагування: мерчант, тип, опис»): the
 * merchant, the type and the description of one transaction. The merchant is a combobox as «Контрагент» of the new
 * transaction form and changes this transaction only (renaming a merchant is its own action). «Витрата» ↔ «Дохід» only
 * for one entered by hand; «Переказ» saves the texts and opens the choice of the other side (`onTransfer`) — the type
 * changes only once that pair is confirmed. The bank's description is shown by the details, read-only, and is never sent.
 */
export function EditTransactionDialog({
  transaction,
  onClose,
  onSaved,
  onTransfer,
}: {
  transaction: Transaction;
  onClose: () => void;
  onSaved: (t: Transaction) => void;
  onTransfer: (t: Transaction) => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [merchants, setMerchants] = useState<Merchant[]>([]);
  const [counterparty, setCounterparty] = useState(transaction.counterparty ?? "");
  const [description, setDescription] = useState(transaction.description ?? "");
  const [type, setType] = useState<EditType>(transaction.type === "income" ? "income" : "expense");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ key: MessageKey; code?: string | undefined } | null>(null);
  const choices = typeChoices(transaction);
  const tooLong = [...description].length > EDIT_DESCRIPTION_MAX;

  useEffect(() => {
    let live = true;
    void outcome(api.GET("/v1/merchants")).then((o) => {
      if (live && o.ok) setMerchants(o.data.items.filter((m) => m.mergedInto === null));
    });
    return () => {
      live = false;
    };
  }, [api]);

  const submit = async () => {
    if (busy || tooLong) return;
    const body = editBody(transaction, { counterparty, description, type });
    if (body === null) {
      if (type === "transfer") onTransfer(transaction);
      else onClose();
      return;
    }
    setBusy(true);
    setError(null);
    const o = await outcome(
      api.PATCH("/v1/transactions/{transactionId}", {
        params: { path: { transactionId: transaction.id } },
        body,
      }),
    );
    setBusy(false);
    if (!o.ok) {
      const f = o.kind === "problem" ? changeFailure(o) : failureOf(o);
      setError({ key: f.key, code: f.code });
      return;
    }
    if (type === "transfer") onTransfer(o.data);
    else onSaved(o.data);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("txDetail.edit.title")}
      text={t("txDetail.edit.text")}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={
        error ? (
          <p>
            {t(error.key)}
            {error.code ? ` ${t("state.error.code", { code: error.code })}` : ""}
          </p>
        ) : undefined
      }
      actions={[
        { label: t("newTx.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t(type === "transfer" ? "txDetail.edit.chooseSide" : "txDetail.merchant.save"),
          busyLabel: t("txDetail.merchant.saving"),
          variant: "primary",
          onClick: () => void submit(),
          disabled: tooLong,
        },
      ]}
    >
      <CounterpartyField
        label={t("txDetail.edit.merchant")}
        merchants={merchants}
        value={counterparty}
        onChange={setCounterparty}
        count={(n) => {
          const rule = new Intl.PluralRules(formatLocaleOf(locale)).select(n);
          const form = (COUNT_FORMS as readonly string[]).includes(rule) ? rule : "other";
          return t(`newTx.counterparty.count.${form}` as MessageKey, { count: n });
        }}
      />
      <p className="ws-muted txd-edit-hint">{t("txDetail.edit.merchantHint")}</p>
      <div className="txd-edit-type">
        <span className="txd-edit-label">{t("txDetail.edit.type")}</span>
        <Segmented
          legend={t("txDetail.edit.type")}
          options={choices.map((c) => ({ value: c, label: t(`txDetail.edit.type.${c}` as MessageKey) }))}
          value={type}
          onChange={(v) => setType(v as EditType)}
        />
        {type === "transfer" ? (
          <p className="ws-muted txd-edit-hint">{t("txDetail.edit.transferHint")}</p>
        ) : null}
      </div>
      <Field
        label={t("newTx.description")}
        value={description}
        onChange={setDescription}
        autoComplete="off"
        error={tooLong ? t("txDetail.edit.descriptionLong") : undefined}
      />
    </Dialog>
  );
}
