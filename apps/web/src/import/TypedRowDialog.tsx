import { useMemo, useState } from "react";
import { formatDate, formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import {
  AmountField,
  DateField,
  Dialog,
  ErrorState,
  Field,
  Segmented,
  Select,
  Skeleton,
} from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { useSpaceToday } from "../space/today.tsx";
import { SUPPORTED } from "./AccountCurrency.tsx";
import { money } from "./leaveOut.tsx";
import { currencyConflict, reasonOf } from "./questionsModel.ts";
import { decide, type FileRow, type ReviewRow } from "./reviewApi.ts";
import {
  changedNames,
  dayAfter,
  FIELDS_OF_REASON,
  fieldsToSend,
  formOf,
  tooLong,
  refusalOf,
  typedFieldsOf,
  type Form,
  type Refusal,
  type TypedName,
  type TypedRow,
} from "./typedFields.ts";
import { useFileRows } from "./useFileRows.ts";
import { bounded } from "./useReviewStep.ts";

export interface TypingRow {
  readonly fileId: string;
  readonly row: number;
  /** The row's number in the file, as the screen shows it. */
  readonly label: number;
}

/**
 * IMP-05@main-flows FR 7: «Вписати» — any field of one row typed by hand before the write. The one dialog of the rows
 * with an error, the rows typed before and the original of the file.
 */
export function TypedRowDialog({
  batchId,
  target,
  error,
  typed,
  recorded,
  onClose,
  onSaved,
}: {
  batchId: string;
  target: TypingRow;
  /** The row as the review lists it, when it has an error. */
  error: ReviewRow | undefined;
  typed: TypedRow | undefined;
  /** The row repeats an operation that is already recorded. */
  recorded: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const rows = useFileRows(batchId, target.fileId, [target.row]);
  const read = rows.values.get(target.row);
  const before = useMemo(() => typedFieldsOf(typed), [typed]);
  const title = t("importQ.type.title", { row: formatNumber(locale, String(target.label)) });
  const frame = { open: true, onClose, title, closeLabel: t("shell.close"), align: "start" as const };
  const cancel = { label: t("importQ.type.cancel"), onClick: onClose, variant: "secondary" as const };

  if (rows.failed)
    return (
      <Dialog {...frame} actions={[cancel]}>
        <ErrorState placement="block" text={t("importQ.type.loadError")} onRetry={rows.retry} />
      </Dialog>
    );
  if (rows.loading)
    return (
      <Dialog {...frame} actions={[cancel]}>
        <div aria-busy="true" role="status" aria-label={t("importQ.type.loading")}>
          <Skeleton variant="row" lines={4} />
        </div>
      </Dialog>
    );
  if (!read) return <Dialog {...frame} text={t("importQ.type.noRow")} actions={[cancel]} />;
  return (
    <TypedRowForm {...{ api, batchId, target, error, read, before, recorded, title, onClose, onSaved }} />
  );
}

function TypedRowForm({
  api,
  batchId,
  target,
  error,
  read,
  before,
  recorded,
  title,
  onClose,
  onSaved,
}: {
  api: ReturnType<typeof useAuthApi>;
  batchId: string;
  target: TypingRow;
  error: ReviewRow | undefined;
  read: FileRow;
  before: ReturnType<typeof typedFieldsOf>;
  recorded: boolean;
  title: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const day = useSpaceToday();
  const [start] = useState(() => formOf(read, before));
  const [form, setForm] = useState<Form>(start);
  const [bad, setBad] = useState<ReadonlySet<TypedName>>(new Set());
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    // A refusal the person answers goes: the value it was about changes.
    setRefusal(null);
    setForm((f) => ({ ...f, [key]: value }));
  };
  const amountSet = (key: "amount" | "fee") => (value: string | null, problem: unknown) => {
    set(key, (value ?? "").replace(/^-/, ""));
    setBad((b) => {
      const next = new Set(b);
      if (problem) next.add(key);
      else next.delete(key);
      return next;
    });
  };

  const fields = fieldsToSend(start, form, before);
  const amountTyped = (fields === undefined ? before : (fields ?? {})).amount !== undefined;
  const reason = error ? reasonOf(error) : null;
  const conflict = error && reason === "currency-conflict" ? currencyConflict(error) : null;
  const said = reason ? t(`importQ.errors.reason.${reason}`) : null;
  const atReason = reason ? (FIELDS_OF_REASON[reason] ?? []) : [];
  /** The line under a field: why the row has an error, what the file printed, what was read before a typed value. */
  const hint = (name: TypedName, ...more: (string | null)[]) => {
    const lines = [
      // The amount and the fee do not repeat the reason the dialog says above.
      name !== "amount" && name !== "fee" && atReason.includes(name)
        ? t("importQ.type.wrong", { reason: said! })
        : null,
      before[name] !== undefined ? t("importQ.type.readWas", { value: readText(name) }) : null,
      ...more,
    ].filter(Boolean);
    return lines.length === 0 ? undefined : lines.join(" ");
  };
  const readText = (name: TypedName): string => {
    const original = formOf(read, {});
    if (name === "amount")
      return original.amount === ""
        ? t("importQ.typed.unread")
        : `${original.sign === "expense" ? "−" : ""}${amountText(original.amount)}`;
    if (name === "fee") return original.fee === "" ? t("importQ.typed.unread") : amountText(original.fee);
    if (original[name] === "") return t("importQ.typed.unread");
    return name === "date" ? formatDate(locale, original.date) : original[name];
  };
  const amountText = (v: string) =>
    start.currency ? money(locale, v, start.currency) : formatNumber(locale, v);
  const refused = (name: TypedName) =>
    refusal?.at === name ? t(`importQ.type.refused.${refusal.issue}` as MessageKey) : undefined;

  const save = async () => {
    if (!fields && fields !== null) return;
    setSending(true);
    setRefusal(null);
    const out = await bounded(
      decide(api, batchId, [{ kind: "row-fields", fileId: target.fileId, row: target.row, fields }]),
    );
    const no = refusalOf(out, fields ?? {}, changedNames(before, fields ?? {}));
    setSending(false);
    if (no) setRefusal(no);
    else onSaved();
  };

  const currencies = [...new Set([...(start.currency ? [start.currency] : []), ...SUPPORTED])];
  const names = new Intl.DisplayNames(locale, { type: "currency" });
  const otherCurrency = form.currency !== "" && form.currency !== (read.legs[0]?.currency ?? read.currency);

  return (
    <Dialog
      open
      onClose={() => (sending ? undefined : onClose())}
      title={title}
      text={said ? t("importQ.type.textError", { reason: said }) : t("importQ.type.text")}
      align="start"
      bar="form"
      closeLabel={t("shell.close")}
      busy={sending}
      note={fields === undefined ? t("importQ.type.unchanged") : undefined}
      error={
        refusal && refusal.at === null ? t(`importQ.type.failed.${refusal.issue}` as MessageKey) : undefined
      }
      actions={[
        { label: t("importQ.type.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t("importQ.type.save"),
          busyLabel: t("importReview.saving"),
          variant: "primary",
          disabled:
            fields === undefined ||
            bad.size > 0 ||
            tooLong(form.amount) ||
            tooLong(form.fee) ||
            form.description.length > 1000,
          onClick: () => void save(),
        },
      ]}
    >
      <div className="imp-type">
        {recorded ? <p className="imp-type-wide">{t("importQ.type.recorded")}</p> : null}
        {day.kind === "ready" ? (
          <DateField
            label={t("importQ.typed.field.date")}
            value={form.date}
            today={day.today}
            max={dayAfter(day.today)}
            limitNote={t("importQ.type.date.limit")}
            onChange={(v) => set("date", v)}
            hint={hint("date")}
            error={refused("date")}
          />
        ) : day.kind === "loading" ? (
          <Skeleton variant="block" className="space-today-loading" />
        ) : (
          <ErrorState placement="block" text={t("importQ.type.loadError")} onRetry={day.retry} />
        )}
        <Select
          label={t("importQ.typed.field.currency")}
          value={form.currency}
          options={currencies.map((c) => ({ value: c, label: `${c} · ${names.of(c) ?? c}` }))}
          onChange={(v) => set("currency", v)}
          hint={hint(
            "currency",
            conflict
              ? t("importQ.errors.currencyConflict", conflict)
              : read.currencyMark
                ? t("importQ.type.printed", { cell: read.currencyMark.text })
                : null,
            form.currency === "" ? t("importQ.type.currency.account") : null,
          )}
          error={refused("currency")}
        />
        {otherCurrency ? (
          <p className="imp-note imp-type-wide" role="status">
            {t("importQ.type.currency.note", { currency: form.currency })}
          </p>
        ) : null}
        <div className="imp-type-wide">
          <Segmented
            legend={t("newTx.type")}
            value={form.sign}
            onChange={(v) => set("sign", v as Form["sign"])}
            options={[
              { value: "expense", label: t("newTx.type.expense") },
              { value: "income", label: t("newTx.type.income") },
            ]}
          />
        </div>
        <AmountField
          label={t("importQ.typed.field.amount")}
          value={form.amount || null}
          currency={form.currency || "EUR"}
          // A currency the file does not state is the account's: no symbol is guessed.
          suffix={form.currency ? undefined : <span />}
          onChange={amountSet("amount")}
          hint={hint(
            "amount",
            error?.reading?.cell ? t("importQ.type.printed", { cell: error.reading.cell }) : null,
            t("importQ.type.amount.hint"),
          )}
          error={tooLong(form.amount) ? t("importQ.type.refused.long") : refused("amount")}
        />
        <AmountField
          label={t("importQ.typed.field.fee")}
          value={form.fee || null}
          currency={form.currency || "EUR"}
          // A currency the file does not state is the account's: no symbol is guessed.
          suffix={form.currency ? undefined : <span />}
          onChange={amountSet("fee")}
          // A typed amount is the whole movement; a fee typed alone is subtracted when the file states fees apart.
          hint={hint("fee", t(amountTyped ? "importQ.type.fee.withAmount" : "importQ.type.fee.alone"))}
          error={tooLong(form.fee) ? t("importQ.type.refused.long") : refused("fee")}
        />
        <div className="imp-type-wide">
          <Field
            label={t("importQ.typed.field.counterparty")}
            value={form.counterparty}
            onChange={(v) => set("counterparty", v)}
            hint={hint("counterparty")}
            error={refused("counterparty")}
          />
        </div>
        <div className="imp-type-wide">
          <Field
            label={t("importQ.typed.field.description")}
            value={form.description}
            onChange={(v) => set("description", v)}
            maxLength={1000}
            hint={hint("description")}
            error={refused("description")}
          />
        </div>
      </div>
    </Dialog>
  );
}
