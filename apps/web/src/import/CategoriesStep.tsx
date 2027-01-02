import { useEffect, useRef, useState } from "react";
import { formatNumber, useI18n, type Locale, type MessageKey } from "@willowsum/i18n";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  PillTabs,
  SearchSelect,
  Select,
  Skeleton,
  Stepper,
  Table,
  WizardBar,
  type TableRow,
} from "@willowsum/ui";
import { hrefFor } from "../routing/useHashPath.ts";
import type { CategoryItem, CategoryTree } from "./categoriesApi.ts";
import {
  countOf,
  effectiveOf,
  FILTERS,
  groupChoices,
  groupsFor,
  matches,
  newNameOf,
  pickerValue,
  problemsOf,
  type Filter,
} from "./categoriesModel.ts";
import { useCategoriesStep, type Choice, type Section } from "./useCategoriesStep.ts";
import { armApply } from "./applyIntent.ts";
import { willAddText } from "./model.ts";
import { useReviewQuiet } from "./useStepOutcomes.ts";
import { neighbour, stepHref, useWizardRow, type WizardStep } from "./useStepRow.ts";
import "./import.css";
import { ReadAgainPanel } from "./ReadAgainPanel.tsx";

const FILTER_LABEL = {
  all: "importCat.filter.all",
  check: "importCat.filter.check",
  existing: "importCat.filter.existing",
  new: "importCat.filter.new",
  transfer: "importCat.filter.transfer",
  skip: "importCat.filter.without",
} as const satisfies Record<Filter, MessageKey>;

const NEW_GROUP = "__new";
const num = (locale: Locale, n: number) => formatNumber(locale, String(n));

/**
 * FR 10: what is typed for a new category — the name, and the group (one of the space, or a new one with its type). It
 * is saved when the field is left or a choice is made; the server says if the name is taken (`duplicate`).
 */
function NewCategory({
  item,
  tree,
  disabled,
  onChoose,
}: {
  item: CategoryItem;
  tree: CategoryTree;
  disabled: boolean;
  onChoose: (c: Choice) => void;
}) {
  const { t } = useI18n();
  const e = effectiveOf(item);
  const made = e.action === "create" ? e : null;
  const [name, setName] = useState(newNameOf(item));
  const [group, setGroup] = useState(made?.groupId ?? NEW_GROUP);
  const [groupName, setGroupName] = useState(made?.newGroup?.name ?? t("importCat.group.hint"));
  const [type, setType] = useState<"expense" | "income">(made?.newGroup?.type ?? "expense");
  const groups = groupChoices(tree);
  const send = (over: { name?: string; group?: string; groupName?: string; type?: "expense" | "income" }) => {
    const g = over.group ?? group;
    const n = (over.name ?? name).trim();
    const gn = (over.groupName ?? groupName).trim();
    if (n === "" || (g === NEW_GROUP && gn === "")) return;
    // A name over the limit stays in its field, which says so; it is not sent (CMP-02@ds FR 15).
    if (n.length > 60 || (g === NEW_GROUP && gn.length > 60)) return;
    onChoose({
      action: "create",
      name: n,
      groupId: g === NEW_GROUP ? null : g,
      newGroup: g === NEW_GROUP ? { name: gn, type: over.type ?? type } : null,
    });
  };
  const error =
    item.duplicate === "existing"
      ? t("importCat.duplicate.existing")
      : item.duplicate === "file"
        ? t("importCat.duplicate.file")
        : null;
  return (
    <span className="imp-cat-new">
      <Field
        size="cell"
        labelHidden
        label={t("importCat.rename.label", { name: item.label })}
        value={name}
        maxLength={60}
        error={error}
        disabled={disabled}
        onChange={setName}
        onBlur={() => send({})}
      />
      <Select
        size="cell"
        labelHidden
        label={t("importCat.group.label", { name: item.label })}
        value={group}
        disabled={disabled}
        options={[
          ...groups.map((g) => ({ value: g.id, label: g.name })),
          { value: NEW_GROUP, label: t("importCat.group.new") },
        ]}
        onChange={(v) => {
          setGroup(v);
          send({ group: v });
        }}
      />
      {group === NEW_GROUP ? (
        <>
          <Field
            size="cell"
            labelHidden
            label={t("importCat.group.name", { name: item.label })}
            value={groupName}
            maxLength={60}
            disabled={disabled}
            onChange={setGroupName}
            onBlur={() => send({})}
          />
          <Select
            size="cell"
            labelHidden
            label={t("importCat.group.type", { name: item.label })}
            value={type}
            disabled={disabled}
            options={[
              { value: "expense", label: t("importCat.group.expense") },
              { value: "income", label: t("importCat.group.income") },
            ]}
            onChange={(v) => {
              const next = v as "expense" | "income";
              setType(next);
              send({ type: next });
            }}
          />
        </>
      ) : null}
    </span>
  );
}

/**
 * IMP-08@main-flows FR 9–11 (G15 part 2; boards «CategoriesScaleZh» and «CategoriesPicker» of Q-073): the step «Категорії»,
 * only for a file with the user's category column. Over the table — the summary and the one line of the names that need no
 * decision; in it the other names by the number of transactions, each with the state of its match, a picker (the alike
 * categories, all by groups, the transfer, «без категорії», a new category) and, for a new one, its name and group.
 * «Імпортувати без категорій» shows its consequences instead of the table. Nothing is made before «Застосувати».
 */
export function CategoriesStep({ batchId }: { batchId: string }) {
  const { t, locale } = useI18n();
  const step = useCategoriesStep(batchId);
  // IMP-08@main-flows FR 6: a skipped «Рахунки» shows its account on «Перевірка», so that step is not passed by.
  const review = useReviewQuiet(batchId);
  const { view } = step;
  const [filter, setFilter] = useState<Filter>("all");
  const heading = useRef<HTMLHeadingElement>(null);
  const ready = view.kind === "ready";
  useEffect(() => {
    if (ready) heading.current?.focus();
  }, [ready]);

  const here: WizardStep = "categories";
  // IMP-08@main-flows AC 26: opening this step clears the «!» of the row.
  const { row, steps, accountsSkipped } = useWizardRow(t, batchId, here);
  const quiet = review.quiet && !accountsSkipped;
  const add = quiet ? review.add : null;
  const head = (
    <Stepper
      size="page"
      steps={steps}
      label={t("import.steps.label")}
      onSelect={(i) => {
        const r = row[i];
        if (r && i < row.findIndex((x) => x.id === here)) window.location.assign(stepHref(batchId, r.id));
      }}
    />
  );
  const prev = neighbour(row, here, -1) ?? "accounts";
  const next = neighbour(row, here, 1) ?? "review";
  const back = () => window.location.assign(stepHref(batchId, prev));
  const go = () => window.location.assign(stepHref(batchId, next));
  const nextLabel = (row.find((r) => r.id === next)?.label ?? "").toLocaleLowerCase(locale);

  if (view.kind === "loading")
    return (
      <div className="imp" aria-busy="true">
        {head}
        <Skeleton variant="row" lines={3} />
      </div>
    );
  if (view.kind === "readAgain")
    return (
      <div className="imp">
        {head}
        <ReadAgainPanel batchId={batchId} onRead={step.reload} />
      </div>
    );
  if (view.kind === "missing")
    return (
      <div className="imp">
        {head}
        <EmptyState
          icon="upload"
          title={t("import.notFound.title")}
          text={t("import.notFound.text")}
          primary={{ label: t("import.notFound.action"), href: hrefFor("/import") }}
        />
      </div>
    );
  if (view.kind === "error")
    return (
      <div className="imp">
        {head}
        <ErrorState text={t("importCat.error")} code={view.failure.supportId} onRetry={step.reload} />
      </div>
    );

  const { sections, tree } = view;
  const title = (
    <h2 className="imp-title" ref={heading} tabIndex={-1}>
      {t("importCat.title")}
    </h2>
  );
  if (sections.length === 0)
    return (
      <div className="imp">
        {head}
        {title}
        <EmptyState icon="check" title={t("importCat.none.title")} text={t("importCat.none.text")} />
        <WizardBar
          onBack={back}
          status={t("importCat.status.none")}
          primary={{ label: t("import.footer.nextTo", { step: nextLabel }), onClick: go }}
        />
      </div>
    );

  const problems = sections.reduce((n, s) => n + (s.list.mode === "none" ? 0 : problemsOf(s.list.items)), 0);
  const sum = (pick: (s: Section) => number) => sections.reduce((n, s) => n + pick(s), 0);
  const allNone = sections.every((s) => s.list.mode === "none");
  const carried = sum((s) => s.list.summary.carried);
  const created = sum((s) => (s.list.mode === "none" ? 0 : s.list.summary.newCategories));
  const transfers = sum((s) => s.list.summary.transfers);

  const table = (s: Section) => {
    const shown = s.list.items.filter((i) => matches(i, filter));
    const rows: TableRow[] = shown.map((item) => {
      const value = pickerValue(item);
      const e = effectiveOf(item);
      const name = newNameOf(item);
      return {
        id: item.key,
        label: item.label,
        cells: {
          label: (
            <span className="imp-acc-name">
              <strong>{item.label}</strong>
              {item.status === "similar" && e.action === "map" && e.category ? (
                <span className="imp-note">
                  {t("importCat.similar", { name: e.category.name, group: e.category.groupName })}
                </span>
              ) : null}
              {item.transfer ? (
                <span className="imp-note" data-testid="imp-cat-transfer-mark">
                  <Icon name="warning" size={16} /> {t("importCat.transfer.note")}
                </span>
              ) : null}
            </span>
          ),
          count: <span>{num(locale, item.count)}</span>,
          decision: (
            <span className="imp-acc-decision">
              <span className="imp-cat-pick">
                <span className="imp-cat-badge">
                  {item.transfer ? (
                    <Badge tone="attention" label={t("importCat.badge.transfer")} />
                  ) : e.action === "skip" ? (
                    <Badge tone="neutral" label={t("importCat.badge.without")} />
                  ) : e.action === "create" ? (
                    <Badge tone="info" label={t("importCat.badge.new")} />
                  ) : item.status === "same" ? (
                    <Badge tone="positive" label={t("importCat.badge.same")} />
                  ) : (
                    <Badge tone="attention" label={t("importCat.badge.check")} />
                  )}
                </span>
                <SearchSelect
                  size="cell"
                  labelHidden
                  label={t("importCat.pick.label", { name: item.label })}
                  searchLabel={t("importCat.pick.search")}
                  nothingFound={t("importCat.pick.nothing")}
                  placeholder={t("importCat.pick.placeholder")}
                  groups={groupsFor(t, tree, item, name)}
                  value={value}
                  disabled={step.busy}
                  onChange={(v) => {
                    if (v === "skip") void step.choose(s.fileId, item.label, { action: "skip" });
                    else if (v === "new")
                      void step.choose(s.fileId, item.label, {
                        action: "create",
                        name: item.label,
                        groupId: null,
                        newGroup: null,
                      });
                    else if (v.startsWith("map:"))
                      void step.choose(s.fileId, item.label, { action: "map", categoryId: v.slice(4) });
                  }}
                />
              </span>
              {e.action === "create" ? (
                <NewCategory
                  key={`${item.key}:${JSON.stringify(item.decision)}`}
                  item={item}
                  tree={tree}
                  disabled={step.busy}
                  onChoose={(c) => void step.choose(s.fileId, item.label, c)}
                />
              ) : null}
            </span>
          ),
        },
      };
    });
    return (
      <Table
        caption={t("importCat.table", { file: s.name })}
        columns={[
          { key: "label", label: t("importCat.col.label"), width: "36%" },
          { key: "count", label: t("importCat.col.count"), width: "14%" },
          { key: "decision", label: t("importCat.col.decision"), type: "decision", width: "50%" },
        ]}
        rows={rows}
        state={rows.length === 0 ? "empty" : "ready"}
        empty={<p className="imp-note">{t("importCat.table.empty")}</p>}
      />
    );
  };

  return (
    <div className="imp imp-categories">
      {head}
      {title}
      {step.saveFailed ? <Banner tone="error" inline title={t("importCat.saveFailed")} /> : null}
      {sections.map((s) => {
        const l = s.list;
        const sm = l.summary;
        return (
          <section key={s.fileId} className="imp-cat-file" aria-label={s.name}>
            {sections.length > 1 ? <h3 className="imp-cat-name">{s.name}</h3> : null}
            {l.mode === "none" ? (
              <div className="imp-cat-off">
                <p>{t("importCat.off.text", { count: num(locale, sm.transactions) })}</p>
                <Button
                  label={t("importCat.off.again")}
                  variant="secondary"
                  disabled={step.busy}
                  onClick={() => void step.setMode([s.fileId], "carry")}
                />
              </div>
            ) : (
              <>
                <p className="imp-intro">
                  {t("importCat.intro", {
                    with: num(locale, sm.withCategory),
                    all: num(locale, sm.transactions),
                  })}
                </p>
                <p className="imp-note">
                  {t("importCat.summary", {
                    file: num(locale, sm.fileCategories),
                    space: num(locale, sm.spaceCategories),
                    existing: num(locale, sm.existing),
                    created: num(locale, sm.newCategories),
                    groups: num(locale, sm.newGroups),
                  })}
                </p>
                <p className="imp-note">
                  {t("importCat.without", { count: num(locale, sm.withoutCategory) })}
                </p>
                {l.unchanged.length > 0 ? (
                  <p className="imp-note imp-cat-unchanged">
                    {t("importCat.unchanged", {
                      count: num(locale, l.unchanged.length),
                      names: l.unchanged.map((u) => u.label).join(", "),
                    })}
                  </p>
                ) : null}
                <PillTabs
                  label={t("importCat.filter.label")}
                  selected={filter}
                  onSelect={(id) => setFilter(id as Filter)}
                  tabs={FILTERS.map((f) => ({
                    id: f,
                    label: t(FILTER_LABEL[f]),
                    count: countOf(l.items, f),
                    disabled: f !== "all" && countOf(l.items, f) === 0,
                  }))}
                >
                  {table(s)}
                </PillTabs>
              </>
            )}
          </section>
        );
      })}
      <WizardBar
        onBack={back}
        status={
          add
            ? willAddText(t, locale, add)
            : allNone
              ? t("importCat.status.off")
              : t("importCat.status", {
                  carried: num(locale, carried),
                  created: num(locale, created),
                  transfers: num(locale, transfers),
                })
        }
        quiet={{
          label: t("importCat.off.action"),
          onClick: () =>
            void step.setMode(
              sections.filter((s) => s.list.mode !== "none").map((s) => s.fileId),
              "none",
            ),
          disabled: allNone || step.busy,
        }}
        primary={{
          // IMP-08@main-flows AC 6: «Перевірка» has no questions — this is the last step before «Готово», and its button is «Застосувати».
          label: quiet ? t("importReview.apply") : t("import.footer.nextTo", { step: nextLabel }),
          onClick: quiet
            ? () => {
                armApply(batchId);
                window.location.assign(stepHref(batchId, "result"));
              }
            : go,
          disabled: problems > 0 || step.busy,
          reason: t("importCat.next.fix"),
        }}
      />
    </div>
  );
}
