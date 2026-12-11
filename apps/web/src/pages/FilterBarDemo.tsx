import { useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import {
  CardFilter,
  Field,
  FilterBar,
  FilterChecks,
  FilterRow,
  Icon,
  ListPanelTemplate,
  type FilterChipItem,
} from "@willowsum/ui";

/**
 * CMP-32@PoC FilterBar in the design-system gallery, on synthetic values: «Фільтри · N» with the chips of the applied
 * filters, the panel with «Рахунки» (several values) and «Тип» (one value), «Скинути все» and «Застосувати».
 */
export function FilterBarDemo() {
  return (
    <>
      <FilterBarPanelDemo />
      <CardFilterDemo />
    </>
  );
}

/** The variant «у картці» (CMP-32 FR 8): the menu with check items and their counts; a choice acts at once. */
function CardFilterDemo() {
  const { t } = useI18n();
  const [state, setState] = useState<readonly string[]>(["over"]);
  const options = [
    { id: "notStarted", label: t("planning.budget.filter.notStarted"), count: 2 },
    { id: "over", label: t("planning.budget.filter.over"), count: 4 },
  ];
  const toggle = (_section: string, id: string) =>
    setState((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  const chips: FilterChipItem[] = state.map((id) => {
    const value = (options.find((o) => o.id === id)?.label ?? "").toLowerCase();
    return {
      id,
      field: t("planning.budget.filter.stateField"),
      value,
      text: t("planning.budget.filter.chipState", { value }),
    };
  });
  return (
    <div className="ws-card gallery-filter-bar" data-case="card-filter">
      <ListPanelTemplate
        label={t("planning.budget.toolbar")}
        search={
          <Field
            label={t("planning.budget.search.label")}
            labelHidden
            type="search"
            size="search"
            value=""
            onChange={() => {}}
            placeholder={t("planning.budget.search.label")}
            prefix={<Icon name="search" size={16} />}
          />
        }
        filters={
          <CardFilter
            count={state.length}
            sections={[
              {
                id: "state",
                label: t("planning.budget.filter.state"),
                options: options.map((o) => ({ ...o, checked: state.includes(o.id) })),
              },
            ]}
            onToggle={toggle}
            onReset={() => setState([])}
            shown={state.length === 0 ? 15 : 4}
            all={15}
            chips={chips}
            onRemove={(id) => toggle("state", id)}
          />
        }
      />
    </div>
  );
}

function FilterBarPanelDemo() {
  const { t, locale } = useI18n();
  const accounts = [
    { value: "a1", label: t("gallery.filterBar.acc1") },
    { value: "a2", label: t("gallery.filterBar.acc2") },
    { value: "a3", label: t("gallery.filterBar.acc3") },
  ];
  const empty = { accounts: [] as string[], type: [] as string[] };
  const [applied, setApplied] = useState({ accounts: ["a1", "a3"], type: ["out"] });
  const [draft, setDraft] = useState(applied);
  const names = (ids: readonly string[]) =>
    ids.map((id) => accounts.find((a) => a.value === id)?.label ?? "").join(", ");
  const typeLabel = (v: string | undefined) =>
    v === "in" ? t("tx.filter.type.in") : v === "out" ? t("tx.filter.type.out") : t("tx.filter.any.type");
  const chips: FilterChipItem[] = [];
  if (applied.accounts.length > 0)
    chips.push({
      id: "accounts",
      field: t("tx.filter.accounts"),
      value: names(applied.accounts),
      text:
        applied.accounts.length === 1
          ? t("tx.filter.chip.account", { name: names(applied.accounts) })
          : t("tx.filter.chip.accounts", { count: applied.accounts.length }),
    });
  if (applied.type.length > 0) {
    const value = t(applied.type[0] === "in" ? "tx.filter.type.inChip" : "tx.filter.type.outChip");
    chips.push({ id: "type", field: t("tx.filter.type"), value, text: t("tx.filter.chip.type", { value }) });
  }
  // The consumer counts the records of the draft (synthetic: 120 + 40 + 7 per account, a type halves the number).
  const perAccount: Record<string, number> = { a1: 120, a2: 40, a3: 7 };
  const base = (draft.accounts.length > 0 ? draft.accounts : Object.keys(perAccount)).reduce(
    (sum, id) => sum + (perAccount[id] ?? 0),
    0,
  );
  const found = draft.type.length > 0 ? Math.ceil(base / 2) : base;
  const form = new Intl.PluralRules(locale === "en" ? "en" : "uk").select(found);
  const applyLabel = t(
    `gallery.filterBar.show.${form === "zero" || form === "two" ? "other" : form}` as MessageKey,
    {
      count: found,
    },
  );
  return (
    <div className="ws-card gallery-filter-bar" data-case="filter-bar">
      <FilterBar
        applyLabel={applyLabel}
        count={chips.length}
        chips={chips}
        onOpen={() => setDraft(applied)}
        onRemove={(id) => setApplied((a) => ({ ...a, [id]: [] }))}
        onApply={() => setApplied(draft)}
        onReset={() => setApplied(empty)}
      >
        <FilterRow
          label={t("tx.filter.accounts")}
          summary={draft.accounts.length > 0 ? names(draft.accounts) : t("tx.filter.any.accounts")}
          unset={draft.accounts.length === 0}
        >
          <FilterChecks
            label={t("tx.filter.accounts")}
            options={accounts}
            value={draft.accounts}
            anyLabel={t("tx.filter.any.accountsOption")}
            onChange={(v) => setDraft((d) => ({ ...d, accounts: v }))}
          />
        </FilterRow>
        <FilterRow
          label={t("tx.filter.type")}
          summary={typeLabel(draft.type[0])}
          unset={draft.type.length === 0}
        >
          <FilterChecks
            label={t("tx.filter.type")}
            multiple={false}
            anyLabel={t("tx.filter.any.type")}
            options={[
              { value: "out", label: t("tx.filter.type.out") },
              { value: "in", label: t("tx.filter.type.in") },
            ]}
            value={draft.type}
            onChange={(v) => setDraft((d) => ({ ...d, type: v }))}
          />
        </FilterRow>
      </FilterBar>
    </div>
  );
}
