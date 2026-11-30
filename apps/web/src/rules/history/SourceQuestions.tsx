import { useEffect, useRef, useState } from "react";
import { formatDate, useI18n, type Locale, type MessageKey } from "@willowsum/i18n";
import { Select } from "@willowsum/ui";
import type { Recognition, Reread } from "./api.ts";
import { columnLabel, OPERATION_KINDS, type Answers, type OperationKind } from "./model.ts";
import type { Change } from "./ReviewSections.tsx";

/**
 * S-299 «Перевірка розпізнавання», the questions about what the file was read from (BUD-21@PoC FR 27, FR 28, FR 31;
 * canvas PocMoneyHistoryReviewQuestions, texts PocMoneyHistoryReviewQuestionsTexts): the source of the date, the
 * amount column and the values of the operation-type column. The system's choice is already selected; an answer is
 * never required and never blocks «Підтвердити»; another source is one click and the file is read again.
 */
interface Props {
  readonly rec: Recognition;
  readonly answers: Answers;
  readonly change: Change;
  readonly locked: boolean;
  /** The body of the re-read and the radio group the focus returns to when the read ends; true — it was read again. */
  readonly onReread: (body: Reread, focusId: string) => Promise<boolean>;
}

const DATE_GROUP = "hist-source-date";
const AMOUNT_GROUP = "hist-source-amount";

const KIND_KEYS: Readonly<Record<OperationKind, MessageKey>> = {
  expense: "history.kind.expense",
  income: "history.kind.income",
  transfer: "history.kind.transfer",
  ignore: "history.kind.ignore",
};
const MEANING_KEYS: Readonly<Record<OperationKind, MessageKey>> = {
  expense: "history.kind.expense.meaning",
  income: "history.kind.income.meaning",
  transfer: "history.kind.transfer.meaning",
  ignore: "history.kind.ignore.meaning",
};

const readAs = (locale: Locale, iso: string): string => {
  try {
    return formatDate(locale, iso);
  } catch {
    return iso;
  }
};

export function SourceQuestionsSection({ rec, answers, change, locked, onReread }: Props) {
  const { t, locale } = useI18n();
  const date = rec.dateSource?.question ? rec.dateSource : null;
  const amount = rec.amountColumn?.question ? rec.amountColumn : null;
  const types = rec.operationTypes;
  if (!date && !amount && !types) return null;
  const count = (n: number) => new Intl.NumberFormat(locale === "uk" ? "uk-UA" : "en-GB").format(n);
  return (
    <section className="ws-card hist-card" aria-labelledby="hist-sources">
      <h2 id="hist-sources" className="ws-text-heading-3">
        {t("history.sources.title")}
      </h2>
      <p className="ws-muted">{t("history.sources.hint")}</p>
      <div className="hist-sources">
        {date ? (
          <Choice
            legend={t("history.source.date.legend")}
            chosen={date.chosen.join(",")}
            system={date.system.join(",")}
            focusId={DATE_GROUP}
            locked={locked}
            options={date.variants.map((v) => ({
              value: v.columns.join(","),
              name: v.columns.map((c, i) => columnLabel(t, v.headers[i] ?? null, c)).join(", "),
              rows: t("history.source.rows", { count: count(v.rows) }),
              details: v.examples.map((e) => `${e.cells.join(" ")} → ${readAs(locale, e.reads)}`),
            }))}
            onPick={(value) => onReread({ dateSource: value.split(",").map(Number) }, DATE_GROUP)}
          />
        ) : null}
        {amount ? (
          <Choice
            legend={t("history.source.amount.legend")}
            chosen={String(amount.chosen)}
            system={String(amount.system)}
            focusId={AMOUNT_GROUP}
            locked={locked}
            options={amount.variants.map((v) => ({
              value: String(v.column),
              name: columnLabel(t, v.header, v.column),
              rows: t("history.source.rows", { count: count(v.rows) }),
              details: v.currency ? [t("history.source.amount.currency", { currency: v.currency })] : [],
            }))}
            onPick={(value) => onReread({ amountColumn: Number(value) }, AMOUNT_GROUP)}
          />
        ) : null}
        {types ? (
          <fieldset className="hist-source">
            <legend className="hist-source-legend">{t("history.source.type.legend")}</legend>
            <p className="ws-muted">
              {types.signed ? t("history.source.type.signed") : t("history.source.type.unsigned")}
            </p>
            <ul className="hist-kinds">
              {types.values.map((v) => {
                const kind = (answers.operationKinds.get(v.value) ?? v.kind) as OperationKind | null;
                return (
                  <li key={v.value} className="hist-kind">
                    <Select
                      label={t("history.source.type.value", { value: v.value, count: count(v.count) })}
                      options={[
                        ...(kind === null
                          ? [{ value: "", label: t("history.kind.unset"), disabled: true }]
                          : []),
                        ...OPERATION_KINDS.map((k) => ({ value: k, label: t(KIND_KEYS[k]) })),
                      ]}
                      value={kind ?? ""}
                      disabled={locked}
                      onChange={(next) =>
                        change({
                          operationKinds: new Map(answers.operationKinds).set(v.value, next as OperationKind),
                        })
                      }
                    />
                    {v.bySign && kind === v.suggested ? (
                      <p className="ws-muted">{t("history.kind.bySign")}</p>
                    ) : null}
                    <p className="ws-muted">
                      {kind ? t(MEANING_KEYS[kind]) : t("history.kind.unset.meaning")}
                    </p>
                  </li>
                );
              })}
            </ul>
            {types.more ? <p className="ws-muted">{t("history.source.type.more")}</p> : null}
          </fieldset>
        ) : null}
      </div>
    </section>
  );
}

interface Option {
  readonly value: string;
  readonly name: string;
  readonly rows: string;
  readonly details: readonly string[];
}

/** One question: a radio group of the variants, the system's choice selected and marked in words. */
function Choice({
  legend,
  options,
  chosen,
  system,
  focusId,
  locked,
  onPick,
}: {
  legend: string;
  options: readonly Option[];
  chosen: string;
  system: string;
  focusId: string;
  locked: boolean;
  onPick: (value: string) => Promise<boolean>;
}) {
  const { t } = useI18n();
  // The click shows at once; the answer is the server's `chosen` once the file is read again.
  const [picked, setPicked] = useState<{ from: string; value: string } | null>(null);
  const shown = picked && picked.from === chosen ? picked.value : chosen;
  // A read that failed: the focus returns to the system's choice, which is selected again.
  const [failed, setFailed] = useState(0);
  const group = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (failed > 0) group.current?.querySelector<HTMLElement>('input[type="radio"]:checked')?.focus();
  }, [failed]);
  return (
    <fieldset className="hist-source" ref={group}>
      <legend className="hist-source-legend">{legend}</legend>
      <ul className="hist-variants">
        {options.map((o) => (
          <li key={o.value}>
            <label className="hist-variant">
              <input
                type="radio"
                name={focusId}
                value={o.value}
                checked={shown === o.value}
                disabled={locked}
                onChange={() => {
                  if (locked || o.value === shown) return;
                  setPicked({ from: chosen, value: o.value });
                  // A read that failed leaves the system's choice selected.
                  void onPick(o.value).then((ok) => {
                    if (ok) return;
                    setPicked(null);
                    setFailed((n) => n + 1);
                  });
                }}
              />
              <span className="hist-variant-text">
                <span className="hist-strong">{o.name}</span>
                <span className="ws-muted">{o.rows}</span>
                {o.value === system ? (
                  <span className="hist-system">{t("history.source.system")}</span>
                ) : null}
                {o.details.map((d) => (
                  <span key={d} className="ws-muted hist-variant-detail">
                    {d}
                  </span>
                ))}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
