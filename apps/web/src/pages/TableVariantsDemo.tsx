import { useState, type ReactNode } from "react";
import { formatMoney, useI18n } from "@willowsum/i18n";
import {
  AcceptTemplate,
  AmountField,
  Badge,
  Button,
  RowQuestion,
  Select,
  Table,
  TablePanel,
  type AcceptRow,
  type SelectOption,
  type TableColumn,
  type TableRow,
} from "@willowsum/ui";

/**
 * CMP-26@main-flows in the gallery, on synthetic records: the comparison variant, the «рішення» column with the panel
 * under the table, «Прийняти пропозиції», the question under a row, and the amount field in a cell.
 */
function useCategories(): readonly SelectOption[] {
  const { t } = useI18n();
  return [
    { value: "food", label: t("gallery.tableVariants.cat1") },
    { value: "home", label: t("gallery.tableVariants.cat2") },
    { value: "transport", label: t("gallery.tableVariants.cat3") },
  ];
}

function Case({ id, caption, children }: { id: string; caption: string; children: ReactNode }) {
  return (
    <figure className="gallery-table__case" data-case={id}>
      <figcaption className="ws-text-label ws-muted">{caption}</figcaption>
      {children}
    </figure>
  );
}

function CompareCase() {
  const { t, locale } = useI18n();
  const choices: SelectOption[] = [
    { value: "keep", label: t("gallery.tableVariants.keep") },
    { value: "merge", label: t("gallery.tableVariants.merge") },
    { value: "skip", label: t("gallery.tableVariants.skip") },
  ];
  const [choice, setChoice] = useState<Record<string, string>>({ a: "keep", b: "merge", c: "keep" });
  const sum = (v: string) => formatMoney(locale, v, "EUR");
  const pair = (id: string, bankDate: string, mineDate: string, text: string, value: string): TableRow => ({
    id,
    label: text,
    cells: {
      bankDate,
      bankText: text,
      bankSum: sum(value),
      mineDate,
      mineText: text,
      mineSum: sum(value),
      match:
        bankDate === mineDate ? (
          <Badge tone="positive" label={t("gallery.tableVariants.matchSame")} />
        ) : (
          <Badge tone="attention" label={t("gallery.tableVariants.matchDate")} />
        ),
      decision: (
        <Select
          size="cell"
          labelHidden
          label={t("gallery.tableVariants.colDecision")}
          options={choices}
          value={choice[id] ?? "keep"}
          onChange={(v) => setChoice((c) => ({ ...c, [id]: v }))}
        />
      ),
    },
    ...(bankDate === mineDate ? {} : { marks: { bankDate: "diff", mineDate: "diff" } as const }),
  });
  const side = (s: "bank" | "mine"): TableColumn[] => [
    { key: `${s}Date`, label: t("gallery.tableVariants.colDate"), side: s, width: "11%" },
    { key: `${s}Text`, label: t("gallery.tableVariants.colText"), side: s, width: "13%" },
    { key: `${s}Sum`, label: t("gallery.tableVariants.colSum"), side: s, type: "amount", width: "12%" },
  ];
  return (
    <Table
      caption={t("gallery.tableVariants.rowCaption")}
      sides={[
        { id: "bank", label: t("gallery.tableVariants.sourceBank") },
        { id: "mine", label: t("gallery.tableVariants.sourceMine") },
      ]}
      columns={[
        ...side("bank"),
        ...side("mine"),
        { key: "match", label: t("gallery.tableVariants.colMatch"), type: "badge", width: "12%" },
        { key: "decision", label: t("gallery.tableVariants.colDecision"), type: "decision", width: "20%" },
      ]}
      rows={[
        pair("a", "12.11.2026", "13.11.2026", "Rozetka", "-1280.50"),
        pair("b", "10.11.2026", "10.11.2026", "Сільпо", "-250.00"),
        pair("c", "09.11.2026", "09.11.2026", t("gallery.tableVariants.longText"), "-1200000.00"),
      ]}
    />
  );
}

function DecisionCase() {
  const { t } = useI18n();
  const choices: SelectOption[] = [
    { value: "keep", label: t("gallery.tableVariants.keep") },
    { value: "merge", label: t("gallery.tableVariants.merge") },
  ];
  const ids = ["a", "b", "c", "d"];
  const [choice, setChoice] = useState<Record<string, string>>({});
  const changed = ids.filter((id) => (choice[id] ?? "keep") !== "keep").length;
  return (
    <>
      <Table
        caption={t("gallery.tableVariants.rowCaption")}
        columns={[
          { key: "date", label: t("gallery.tableVariants.colDate"), width: "20%" },
          { key: "text", label: t("gallery.tableVariants.colText"), width: "50%" },
          { key: "decision", label: t("gallery.tableVariants.colDecision"), type: "decision", width: "30%" },
        ]}
        rows={ids.map((id, i) => ({
          id,
          cells: {
            date: `0${i + 1}.11.2026`,
            text: i === 2 ? t("gallery.tableVariants.longText") : t("gallery.tableVariants.merchant"),
            decision: (
              <Select
                size="cell"
                labelHidden
                label={t("gallery.tableVariants.colDecision")}
                options={choices}
                value={choice[id] ?? "keep"}
                onChange={(v) => setChoice((c) => ({ ...c, [id]: v }))}
              />
            ),
          },
        }))}
      />
      <TablePanel
        label={t("table.decision.panel")}
        status={t("table.decision.status", { count: String(changed) })}
      />
    </>
  );
}

function AcceptCase() {
  const { t } = useI18n();
  const options = useCategories();
  const [cats, setCats] = useState<Record<string, string>>({
    a: "food",
    b: "home",
    c: "food",
    d: "transport",
    e: "home",
    f: "food",
    g: "transport",
    h: "",
  });
  const [accepted, setAccepted] = useState<number | null>(null);
  const rows: AcceptRow[] = Object.keys(cats).map((id, i) => ({
    id,
    hasValue: cats[id] !== "",
    label: `${t("gallery.tableVariants.merchant")} ${i + 1}`,
    cells: {
      text: i === 6 ? t("gallery.tableVariants.longText") : `${t("gallery.tableVariants.merchant")} ${i + 1}`,
      category: (
        <Select
          size="cell"
          labelHidden
          label={t("gallery.tableVariants.colCategory")}
          options={options}
          value={cats[id] ?? ""}
          onChange={(v) => setCats((c) => ({ ...c, [id]: v }))}
        />
      ),
    },
  }));
  return (
    <>
      <AcceptTemplate
        caption={t("gallery.tableVariants.rowCaption")}
        columns={[
          { key: "text", label: t("gallery.tableVariants.colText"), width: "50%" },
          { key: "category", label: t("gallery.tableVariants.colCategory"), type: "decision", width: "50%" },
        ]}
        rows={rows}
        value={{ with: t("gallery.tableVariants.with"), choose: t("gallery.tableVariants.choose") }}
        onAccept={(ids) => setAccepted(ids.length)}
      />
      <p className="ws-muted" role="status">
        {accepted === null ? "" : t("gallery.tableVariants.accepted", { count: String(accepted) })}
      </p>
    </>
  );
}

function QuestionCase() {
  const { t } = useI18n();
  const options = useCategories();
  const [cats, setCats] = useState<Record<string, string>>({ a: "home", b: "food" });
  const [open, setOpen] = useState<string | null>(null);
  const [rule, setRule] = useState<ReadonlySet<string>>(new Set());
  const label = (id: string) => options.find((o) => o.value === cats[id])?.label ?? "";
  const merchants: Record<string, string> = { a: t("gallery.tableVariants.merchant"), b: "Сільпо" };
  const rows: TableRow[] = ["a", "b"].map((id) => ({
    id,
    label: merchants[id] ?? id,
    ...(open === id ? { tone: "info" as const } : {}),
    cells: {
      merchant: merchants[id] ?? id,
      category: rule.has(id) ? (
        <span>
          {t("gallery.tableVariants.questionDone", { category: label(id) })}{" "}
          <Button
            label={t("gallery.tableVariants.change")}
            variant="quiet"
            size="sm"
            onClick={() => setRule((r) => new Set([...r].filter((x) => x !== id)))}
          />
        </span>
      ) : (
        <Select
          size="cell"
          labelHidden
          label={t("gallery.tableVariants.colCategory")}
          options={options}
          value={cats[id] ?? ""}
          onChange={(v) => {
            setCats((c) => ({ ...c, [id]: v }));
            setOpen(id);
          }}
        />
      ),
    },
    detail:
      open === id ? (
        <RowQuestion
          title={t("gallery.tableVariants.questionTitle", {
            category: label(id),
            merchant: merchants[id] ?? id,
          })}
          basis={t("gallery.tableVariants.questionBasis")}
          actionLabel={t("gallery.tableVariants.questionAction")}
          onAction={() => {
            setRule((r) => new Set(r).add(id));
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      ) : undefined,
  }));
  return (
    <Table
      caption={t("gallery.tableVariants.rowCaption")}
      columns={[
        { key: "merchant", label: t("gallery.tableVariants.colText"), width: "40%" },
        { key: "category", label: t("gallery.tableVariants.colCategory"), width: "60%" },
      ]}
      rows={rows}
      onOpen={(row) => setOpen(row.id)}
    />
  );
}

function AmountCase() {
  const { t, locale } = useI18n();
  const [value, setValue] = useState<string | null>("3200.00");
  return (
    <Table
      caption={t("gallery.tableVariants.rowCaption")}
      columns={[
        { key: "text", label: t("gallery.tableVariants.colText"), width: "50%" },
        { key: "balance", label: t("gallery.tableVariants.colBalance"), type: "amount", width: "50%" },
      ]}
      rows={[
        {
          id: "a",
          cells: {
            text: t("gallery.tableVariants.merchant"),
            balance: (
              <AmountField
                size="cell"
                labelHidden
                label={t("gallery.tableVariants.colBalance")}
                value={value}
                currency="EUR"
                onChange={(v) => setValue(v)}
              />
            ),
          },
        },
        {
          id: "b",
          cells: { text: "Сільпо", balance: formatMoney(locale, "415.20", "EUR") },
        },
        {
          id: "c",
          cells: { text: "Нова пошта", balance: formatMoney(locale, "-2400.00", "EUR") },
        },
      ]}
    />
  );
}

export function TableVariantsDemo() {
  const { t } = useI18n();
  return (
    <div className="gallery-table">
      <p className="ws-muted">{t("gallery.tableVariants.intro")}</p>
      <Case id="table-compare" caption={t("gallery.tableVariants.compare")}>
        <CompareCase />
      </Case>
      <Case id="table-decision" caption={t("gallery.tableVariants.decision")}>
        <DecisionCase />
      </Case>
      <Case id="table-accept" caption={t("gallery.tableVariants.accept")}>
        <AcceptCase />
      </Case>
      <Case id="table-question" caption={t("gallery.tableVariants.question")}>
        <QuestionCase />
      </Case>
      <Case id="table-amount" caption={t("gallery.tableVariants.amount")}>
        <AmountCase />
      </Case>
    </div>
  );
}
