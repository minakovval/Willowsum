import { useState } from "react";
import { formatDate, formatMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import {
  Badge,
  Button,
  EmptyState,
  PillTabs,
  Select,
  Table,
  type SelectOption,
  formatPeriodRange,
  type TableRow,
} from "@willowsum/ui";
import { accountsPhrase } from "../../transactions/scope.ts";
import type { ComparedAccounts } from "./useComparedAccounts.ts";
import {
  canTakeCategory,
  keepOf,
  pillRows,
  type Books,
  type Choice,
  type Group,
  type Pill,
  type ShownRow,
  type Status,
} from "./reimportModel.ts";

/** The rows drawn at once: the screen is a check, and a table may hold thousands of rows. */
export const SHOWN = 100;

const GROUP_TONE = { changed: "attention", new: "positive", missing: "neutral", unchanged: "info" } as const;
const GROUP_LABEL: Record<Group, MessageKey> = {
  changed: "reimport.group.changed",
  new: "reimport.group.new",
  missing: "reimport.group.missing",
  unchanged: "reimport.group.unchanged",
};
const PILL_LABEL: Record<Pill, MessageKey> = {
  all: "reimport.pill.all",
  changed: "reimport.pill.changed",
  new: "reimport.pill.new",
  missing: "reimport.pill.missing",
  unchanged: "reimport.pill.unchanged",
};
const PILLS: readonly Pill[] = ["all", "changed", "new", "missing", "unchanged"];

/**
 * IMP-04@main-flows FR 3, FR 4; IMP-18@main-flows AC1 (G19 part 2): the comparison table of the re-import of a table.
 * Over it the pills «Усі», «Змінені», «Нові», «Зниклі з таблиці», «Без змін» with the counts; a changed row has the
 * table's values on the left («У таблиці тепер») and Willowsum's on the right («У Willowsum»), the differing field
 * marked, and the decision «Взяти» («Як у таблиці» / «Як у Willowsum»); a missing row has «Лишити» / «Прибрати». The
 * line under the table says what the apply does. The screen draws what the server planned and decides nothing itself.
 */
export function ReimportCompare(props: {
  shown: readonly ShownRow[];
  counts: Readonly<Record<Pill, number>>;
  books: Books;
  choices: ReadonlyMap<string, Choice>;
  status: Status;
  onChoose: (id: string, choice: Choice) => void;
  busy?: boolean;
  /** No `onApply` — the comparison is part of «Перевірка», whose own «Застосувати» applies it. */
  onApply?: () => void;
  applyError?: string | null;
  /** The decisions are applied: the comparison no longer says that nothing is written. */
  written?: boolean;
  /** The accounts the comparison covers and their names; without the names the summary says the period only. */
  accounts?: ComparedAccounts | undefined;
}) {
  const { shown, counts, books, choices, status, onChoose, busy, onApply, applyError, written, accounts } =
    props;
  const { t, locale } = useI18n();
  const [pill, setPill] = useState<Pill>("all");
  const listed = pillRows(shown, pill);
  const drawn = listed.slice(0, SHOWN);
  // Guide 3.6: the period of every row of the sheet (not only the drawn ones) and the accounts compared.
  const dates = shown.flatMap((r) => (r.sheet ? [r.sheet.date] : [])).sort();
  const first = dates[0];
  const last = dates.at(-1);

  const money = (m: { amount: string; currency: string } | undefined) =>
    m ? formatMoney(locale, m.amount, m.currency) : "—";
  // A date is never cut with an ellipsis (TruncatedText): on one line at 1280 px, wrapped before the year when narrower.
  const day = (iso: string | undefined) =>
    iso ? <span className="imp-reimport-date">{formatDate(locale, iso)}</span> : "—";

  // Guide 1.11, 17.3: rows are told apart by their description, so it wraps and is read whole, never cut.
  const words = (text: string) => <span className="imp-reimport-text">{text}</span>;

  const rows: TableRow[] = drawn.map((r) => {
    const tx = r.transactionId ? books.get(r.transactionId) : undefined;
    const booksText = tx ? (tx.counterparty ?? tx.description ?? "—") : "—";
    const sheetText = r.sheet ? (r.sheet.description ?? "—") : "—";
    const marks: Record<string, "diff"> = {};
    if (r.group === "changed") {
      if (r.field === "date") marks["sDate"] = marks["bDate"] = "diff";
      if (r.field === "description") marks["sText"] = marks["bText"] = "diff";
      if (r.field === "amount") marks["sAmount"] = marks["bAmount"] = "diff";
      if (r.field === "category") marks["sCategory"] = "diff";
    }
    return {
      id: r.id,
      label: r.row ? t("reimport.rowLabel", { row: r.row }) : booksText,
      marks,
      cells: {
        row: (
          <span className="imp-reimport-row">
            <span>{r.row ? String(r.row) : "—"}</span>
            <Badge tone={GROUP_TONE[r.group]} label={t(GROUP_LABEL[r.group])} />
          </span>
        ),
        sDate: day(r.sheet?.date),
        sText: words(sheetText),
        sAmount: money(r.sheet?.amount),
        sCategory: words(r.sheet?.category ?? "—"),
        bDate: day(tx?.date),
        bText: words(booksText),
        bAmount: money(tx?.amount),
        decision: decisionCell(r),
      },
    };
  });

  function decisionCell(r: ShownRow) {
    if (r.group === "changed") {
      // A changed category can be taken from the table only when its id is known (IMP-04 AC6).
      // The options are named as the two columns (guide 10.3); a value from the bank is told apart by its mark.
      const keep: SelectOption = { value: keepOf(r), label: t("reimport.take.books") };
      const options: SelectOption[] =
        r.field === "category" && !canTakeCategory(r)
          ? [keep]
          : [{ value: "sheet", label: t("reimport.take.sheet") }, keep];
      return (
        <span className="imp-reimport-decision">
          <Select
            size="cell"
            labelHidden
            label={t("reimport.col.take")}
            options={options}
            value={choices.get(r.id) ?? keep.value}
            onChange={(v) => onChoose(r.id, v as Choice)}
          />
          {r.yourChange ? <Badge tone="info" label={t("reimport.yourChange")} /> : null}
          {keep.value === "bank" ? <Badge tone="info" label={t("reimport.fromBank")} /> : null}
        </span>
      );
    }
    if (r.group === "missing")
      return (
        <Select
          size="cell"
          labelHidden
          label={t("reimport.col.take")}
          options={[
            { value: "keep", label: t("reimport.missing.keep") },
            { value: "remove", label: t("reimport.missing.remove") },
          ]}
          value={choices.get(r.id) ?? "keep"}
          onChange={(v) => onChoose(r.id, v as Choice)}
        />
      );
    return (
      <span className="ws-muted">
        {r.group === "new" ? t("reimport.decision.new") : t("reimport.decision.same")}
      </span>
    );
  }

  return (
    <section className="imp-reimport" aria-label={t("reimport.title")}>
      <div className="imp-reimport-head">
        <h3>{t("reimport.title")}</h3>
      </div>
      <div>
        <PillTabs
          label={t("reimport.filter")}
          tabs={PILLS.map((id) => ({ id, label: t(PILL_LABEL[id]), count: counts[id] }))}
          selected={pill}
          onSelect={(id) => setPill(id as Pill)}
        >
          {drawn.length === 0 ? (
            <EmptyState icon="check" title={t("reimport.empty")} text="" />
          ) : (
            <Table
              className="imp-reimport-table"
              caption={t("reimport.title")}
              sides={[
                { id: "sheet", label: t("reimport.side.sheet") },
                { id: "books", label: t("reimport.side.books") },
              ]}
              columns={[
                { key: "row", label: t("reimport.col.row"), width: "8%" },
                { key: "sDate", label: t("reimport.col.date"), side: "sheet", width: "12%" },
                { key: "sText", label: t("reimport.col.text"), side: "sheet", width: "12.5%" },
                {
                  key: "sAmount",
                  label: t("reimport.col.amount"),
                  side: "sheet",
                  type: "amount",
                  width: "9.5%",
                },
                { key: "sCategory", label: t("reimport.col.category"), side: "sheet", width: "9%" },
                { key: "bDate", label: t("reimport.col.date"), side: "books", width: "12%" },
                { key: "bText", label: t("reimport.col.text"), side: "books", width: "11.5%" },
                {
                  key: "bAmount",
                  label: t("reimport.col.amount"),
                  side: "books",
                  type: "amount",
                  width: "9.5%",
                },
                { key: "decision", label: t("reimport.col.take"), type: "decision", width: "16%" },
              ]}
              rows={rows}
            />
          )}
        </PillTabs>
      </div>
      {listed.length > SHOWN ? (
        <p className="imp-note">{t("reimport.first", { shown: String(SHOWN) })}</p>
      ) : null}
      <p className="imp-reimport-status" role="status" data-testid="reimport-status">
        {t("reimport.status", {
          add: String(status.add),
          merge: String(status.merge),
          update: String(status.update),
          same: String(status.same),
        })}
      </p>
      {first && last ? (
        <p className="imp-note" data-testid="reimport-scope">
          {[
            t("reimport.scope", { range: formatPeriodRange(locale, first, last) }),
            ...(accounts ? [accountsPhrase(t, accounts.ids, accounts.names)] : []),
          ].join(" · ")}
        </p>
      ) : null}
      {written ? null : <p className="imp-note">{t("import.notWritten")}</p>}
      {applyError ? (
        <p role="alert" className="ws-error-text">
          {applyError}
        </p>
      ) : null}
      {onApply ? (
        <div className="imp-reimport-actions">
          <Button label={t("reimport.apply")} loading={busy === true} onClick={onApply} />
        </div>
      ) : null}
    </section>
  );
}
