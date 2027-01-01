import { useEffect, useMemo, useState } from "react";
import { Decimal } from "@willowsum/domain-kernel";
import { formatDate, useI18n, useT } from "@willowsum/i18n";
import {
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Field,
  Icon,
  Progress,
  Skeleton,
} from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { AppLayout } from "../../pages/AppLayout.tsx";
import {
  childPath,
  importPath,
  rootOf,
  sectionOf,
  suggestionsOriginOf,
  TRANSACTIONS,
} from "../../routing/routes.ts";
import { hrefFor } from "../../routing/useHashPath.ts";
import { useDocumentTitle } from "../../useDocumentTitle.ts";
import { deleteHistoryFile } from "../history/api.ts";
import { HistoryUploadDialog } from "../history/HistoryUploadDialog.tsx";
import { codeOf, counted, type ConditionIn, type RuleBody } from "../api.ts";
import { RuleDialog } from "../RuleDialog.tsx";
import { REFUSED } from "./AcceptDialog.tsx";
import { announceAccepted } from "./acceptedNotice.ts";
import {
  acceptSelected,
  conditionsOf,
  itemOf,
  matchSelected,
  restartDerivation,
  selectedByDefault,
  stepOf,
  useSuggestions,
  type AcceptMatches,
  type DerivationRun,
  type Page,
  type Step,
  type Suggestion,
} from "./api.ts";
import { categoryPath, conditionsText, Group, SuggestionRow, totalsText } from "./SuggestionRows.tsx";
import "./suggestions.css";

/**
 * S-301 «Гроші › Транзакції › Правила › Правила з вашої історії» (BUD-21@main-flows FR 8–10, FR 12, AC6, AC8, AC11,
 * AC15–AC17; BUD-21@PoC FR 21, FR 22, AC20, AC21, AC25, AC26; BUD-14 FR 16): the check on the user's history, two steps
 * «Впевнені» and «Невпевнені», rules grouped by category with the sum per currency, the pencil (S-198 changes only the
 * row), «Видалити файл», the flag «Розібрати й минулі транзакції без категорії» and the panel with «Прийняти N правил».
 * There is no «Відхилити» (FR 10): a rule without a tick is not created. The server decides what is selected, matched and
 * in conflict; the page holds the user's choices and sends them in one request.
 */
export function SuggestionsPage() {
  const t = useT();
  useDocumentTitle(t("suggestions.title"));
  return (
    <AppLayout sectionId="money" pageId={TRANSACTIONS.id}>
      <div className="sug-page">
        <nav className="ws-breadcrumbs" aria-label={t("shell.breadcrumbs")}>
          <ol>
            <li>
              <a href={hrefFor(rootOf(sectionOf(TRANSACTIONS)).path)}>{t("shell.nav.money")}</a>
            </li>
            <li>
              <a href={hrefFor(TRANSACTIONS.path)}>{t(TRANSACTIONS.label)}</a>
            </li>
            <li>
              <a href={hrefFor(childPath("rules"))}>{t("rules.crumb")}</a>
            </li>
            <li aria-current="page">{t("suggestions.title")}</li>
          </ol>
        </nav>
        <Body />
      </div>
    </AppLayout>
  );
}

type Open =
  | { readonly kind: "none" }
  | { readonly kind: "upload" }
  | { readonly kind: "delete" }
  | { readonly kind: "edit"; readonly ordinal: number };

/** The rules of one category (FR 9): the group, its totals per currency — summed within a currency only. */
type Bucket = {
  readonly key: string;
  readonly rows: Suggestion[];
  readonly matched: number;
  readonly totals: { currency: string; amount: string }[];
};

function bucketsOf(rows: readonly Suggestion[]): Bucket[] {
  const by = new Map<string, Suggestion[]>();
  for (const s of rows) {
    const key = s.action === "transfer" ? "transfer" : s.categoryId;
    by.set(key, [...(by.get(key) ?? []), s]);
  }
  return [...by]
    .map(([key, list]) => {
      const sums = new Map<string, Decimal>();
      for (const s of list)
        for (const x of s.totals)
          sums.set(x.currency, (sums.get(x.currency) ?? new Decimal("0")).plus(x.amount));
      return {
        key,
        rows: list,
        matched: list.reduce((n, s) => n + s.matched, 0),
        totals: [...sums]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([currency, amount]) => ({ currency, amount: amount.toFixed() })),
      };
    })
    .sort((a, b) => b.matched - a.matched);
}

type Counting =
  | { readonly kind: "counting" }
  | { readonly kind: "ready"; readonly data: AcceptMatches }
  | { readonly kind: "error" };

function Body() {
  const t = useT();
  const { locale } = useI18n();
  const api = useAuthApi();
  const { page, refs, reload, retry } = useSuggestions();
  const [open, setOpen] = useState<Open>({ kind: "none" });
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | undefined>();
  const [chosenStep, setChosenStep] = useState<Step | null>(null);
  const [query, setQuery] = useState("");
  // FR 12: on by default; it changes only transactions without a category (the server's rule).
  const [apply, setApply] = useState(true);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const [answer, setCounted] = useState<{ readonly key: string; readonly state: Counting } | null>(null);
  // The user's own choices by ordinal; a suggestion without one follows the server's default (FR 10).
  const [touched, setTouched] = useState<ReadonlyMap<number, boolean>>(new Map());
  const [edits, setEdits] = useState<ReadonlyMap<number, RuleBody>>(new Map());

  const view = page.kind === "ready" ? page.view : null;
  const suggestions = useMemo(() => view?.suggestions ?? [], [view]);
  const checked = (s: Suggestion) => touched.get(s.ordinal) ?? selectedByDefault(s);
  /** A suggestion whose category is gone cannot be accepted until the pencil gives it another one. */
  const canSelect = (s: Suggestion) => !s.categoryDeleted || edits.has(s.ordinal);
  const isSelected = (s: Suggestion) => canSelect(s) && checked(s);
  const selected = suggestions.filter(isSelected);

  const confident = suggestions.filter((s) => stepOf(s) === "confident");
  const unsure = suggestions.filter((s) => stepOf(s) === "unsure");
  const step: Step = chosenStep ?? (confident.length === 0 && unsure.length > 0 ? "unsure" : "confident");
  const last = step === "unsure" || unsure.length === 0;
  const inStep = step === "confident" ? confident : unsure;
  const needle = query.trim().toLocaleLowerCase(locale);
  const shown = needle
    ? inStep.filter((s) =>
        `${conditionsText(t, locale, edits.has(s.ordinal) ? (edits.get(s.ordinal)!.conditions as ConditionIn[]) : conditionsOf(s), refs)} ${
          categoryPath(refs, edits.get(s.ordinal)?.categoryId ?? s.categoryId) ?? ""
        }`
          .toLocaleLowerCase(locale)
          .includes(needle),
      )
    : inStep;
  const buckets = useMemo(() => bucketsOf(shown), [shown]);

  const choose = (rows: readonly Suggestion[], on: boolean) =>
    setTouched((m) => {
      const next = new Map(m);
      for (const s of rows) if (canSelect(s)) next.set(s.ordinal, on);
      return next;
    });

  // FR 12: how many transactions without a category the ticked rules would give one — read again when the ticks change.
  const wanted = JSON.stringify(selected.map((s) => [s.ordinal, edits.get(s.ordinal) ?? null]));
  const derivationId = view?.derivation.id;
  useEffect(() => {
    if (!derivationId || selected.length === 0) return;
    let live = true;
    void matchSelected(
      api,
      derivationId,
      selected.map((s) => itemOf(s.ordinal, edits.get(s.ordinal))),
    ).then((o) => {
      if (live)
        setCounted({ key: wanted, state: o.ok ? { kind: "ready", data: o.data } : { kind: "error" } });
    });
    return () => {
      live = false;
    };
    // `wanted` stands for the selection and its pencil changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, derivationId, wanted]);

  // The answer counts only for the ticks it was asked for; until it arrives the page says it is counting.
  const counting: Counting = answer !== null && answer.key === wanted ? answer.state : { kind: "counting" };

  const accept = async () => {
    if (busy || !view || selected.length === 0) return;
    setBusy(true);
    setAcceptError(null);
    // FR 12: the ticked flag is sent also while the count is loading or after it failed — the server makes its own plan;
    // only a count of 0 leaves nothing to ask for (with `apply` it would record a run of 0 transactions).
    const withRun = apply && !(counting.kind === "ready" && counting.data.count === 0);
    const o = await acceptSelected(
      api,
      view.derivation.id,
      selected.map((s) => itemOf(s.ordinal, edits.get(s.ordinal))),
      withRun,
    );
    setBusy(false);
    if (!o.ok) {
      setAcceptError(t(REFUSED[codeOf(o) ?? ""] ?? "suggestions.accept.error", { limit: 500 }));
      if (codeOf(o) === "HISTORY_SUGGESTIONS_CHANGED") reload();
      return;
    }
    // FR 11: the acceptance returns to where the page was opened from — «Готово» of the import, or the tab «Правила» —
    // and the toast with «Відмінити» is shown there.
    announceAccepted(o.data);
    const from = suggestionsOriginOf(window.location.hash);
    window.location.assign(hrefFor(from ? importPath(from, "result") : childPath("rules")));
  };

  const remove = async (run: DerivationRun) => {
    if (busy) return;
    setBusy(true);
    setDeleteError(undefined);
    const o = await deleteHistoryFile(api, run.batchId);
    setBusy(false);
    if (!o.ok) return setDeleteError(t("suggestions.history.delete.error"));
    setOpen({ kind: "none" });
    setTouched(new Map());
    setEdits(new Map());
    reload();
  };

  // «Завантажити файл історії» stands once on the screen (#2736): an empty state that offers it takes it from the header.
  const emptyUpload =
    page.kind === "none" ||
    (page.kind === "ready" &&
      page.run.status === "completed" &&
      !!page.view &&
      suggestions.length === 0 &&
      page.view.check?.status !== "too_short");

  const header = (
    <div className="sug-head">
      <div className="sug-head-text">
        <h1>{t("suggestions.title")}</h1>
        {page.kind === "ready" ? (
          <p className="ws-muted">
            {t("suggestions.lead")}{" "}
            {page.fileName ? t("suggestions.intro", { name: page.fileName }) : t("suggestions.introNoName")}
          </p>
        ) : null}
      </div>
      {page.kind === "off" || page.kind === "loading" || page.kind === "none" ? null : (
        <div className="sug-head-actions" role="group" aria-label={t("suggestions.title")}>
          {page.kind === "ready" ? (
            <Button
              icon="trash"
              label={t("history.delete")}
              onClick={() => {
                setDeleteError(undefined);
                setOpen({ kind: "delete" });
              }}
            />
          ) : null}
          {emptyUpload ? null : (
            <Button
              icon="upload"
              label={t("history.action.upload")}
              onClick={() => setOpen({ kind: "upload" })}
            />
          )}
        </div>
      )}
    </div>
  );

  let content;
  if (page.kind === "loading")
    content = (
      <div className="ws-card" aria-busy="true">
        <Skeleton variant="row" lines={6} />
      </div>
    );
  else if (page.kind === "off") content = <p className="ws-muted">{t("history.unavailable")}</p>;
  else if (page.kind === "error")
    content = (
      <ErrorState placement="block" text={t("suggestions.error")} code={page.supportId} onRetry={retry} />
    );
  else if (page.kind === "none")
    content = (
      <EmptyState
        placement="block"
        title={t("suggestions.empty.title")}
        text={t("suggestions.empty.text")}
        primary={{ label: t("history.action.upload"), onClick: () => setOpen({ kind: "upload" }) }}
      />
    );
  else if (page.run.status === "running")
    content = (
      <section className="ws-card sug-progress" aria-busy="true">
        <Progress
          label={t("history.loading.deriveName")}
          value={page.run.processed}
          max={Math.max(page.run.count, 1)}
          text={t("history.loading.derive", { done: page.run.processed, total: page.run.count })}
        />
        <Skeleton variant="row" lines={4} />
      </section>
    );
  else if (page.run.status === "failed" || !page.view)
    content = (
      <ErrorState
        placement="block"
        text={t("suggestions.error")}
        onRetry={() => {
          if (page.kind !== "ready") return;
          void restartDerivation(api, page.run.batchId).then(retry);
        }}
      />
    );
  else
    content = (
      <>
        <Check view={page.view} />
        {suggestions.length === 0 ? (
          <EmptyState
            placement="block"
            title={t("suggestions.empty.title")}
            text={t(
              page.view.check?.status === "too_short" ? "suggestions.empty.short" : "suggestions.empty.text",
            )}
            {...(page.view.check?.status === "too_short"
              ? {}
              : {
                  primary: { label: t("history.action.upload"), onClick: () => setOpen({ kind: "upload" }) },
                })}
          />
        ) : (
          <>
            <div className="sug-toolbar">
              <ol className="sug-steps" aria-label={t("suggestions.steps")}>
                {(["confident", "unsure"] as const).map((id, i) => (
                  <li key={id}>
                    <Button
                      variant={id === step ? "tonal" : "quiet"}
                      size="sm"
                      current={id === step ? "step" : undefined}
                      // The step's number and, apart from it, how many rules it has.
                      label={t("suggestions.step.label", {
                        number: i + 1,
                        step: t(`suggestions.step.${id}`),
                        rules: counted(
                          t,
                          locale,
                          "suggestions.rule",
                          id === "confident" ? confident.length : unsure.length,
                        ),
                      })}
                      onClick={() => setChosenStep(id)}
                    />
                  </li>
                ))}
              </ol>
              <div className="sug-search">
                <Field
                  label={t("suggestions.search")}
                  labelHidden
                  type="search"
                  size="search"
                  value={query}
                  onChange={setQuery}
                  placeholder={t("suggestions.search")}
                  prefix={<Icon name="search" size={16} />}
                />
              </div>
            </div>
            {step === "unsure" ? <p className="ws-muted">{t("suggestions.unsure.lead")}</p> : null}
            {inStep.length === 0 ? (
              <p className="ws-muted">{t("suggestions.step.empty")}</p>
            ) : shown.length === 0 ? (
              <p className="ws-muted" role="status">
                {t("suggestions.search.none")}
              </p>
            ) : (
              buckets.map((g) => (
                <Group
                  key={g.key}
                  id={g.key}
                  title={
                    g.key === "transfer"
                      ? t("suggestions.group.transferName")
                      : (categoryPath(refs, g.key) ?? "—")
                  }
                  meta={t(g.totals.length > 0 ? "suggestions.group.metaTotal" : "suggestions.group.meta", {
                    rules: counted(t, locale, "suggestions.rule", g.rows.length),
                    transactions: counted(t, locale, "suggestions.tx", g.matched),
                    total: totalsText(locale, g.totals),
                  })}
                  rows={g.rows}
                  isSelected={isSelected}
                  canSelect={canSelect}
                  onSelectAll={(on) => choose(g.rows, on)}
                >
                  {g.rows.map((s) => (
                    <SuggestionRow
                      key={s.ordinal}
                      s={s}
                      refs={refs}
                      checked={isSelected(s)}
                      disabled={!canSelect(s)}
                      edited={edits.get(s.ordinal)}
                      unsure={step === "unsure"}
                      onToggle={(on) => choose([s], on)}
                      onEdit={() => setOpen({ kind: "edit", ordinal: s.ordinal })}
                    />
                  ))}
                </Group>
              ))
            )}
          </>
        )}
      </>
    );

  const editing = open.kind === "edit" ? suggestions.find((s) => s.ordinal === open.ordinal) : undefined;
  const tagsOf = (s: Suggestion) => edits.get(s.ordinal)?.tags ?? s.tags;
  const confidentPicked = confident.filter(isSelected).length;
  const unsurePicked = unsure.filter(isSelected).length;
  const none =
    selected.length === 0 ? ({ disabled: true, disabledReason: t("suggestions.panel.none") } as const) : {};
  const matches = counting.kind === "ready" ? counting.data : null;
  return (
    <>
      {header}
      {content}
      {view && suggestions.length > 0 ? (
        <>
          {last ? (
            <section className="ws-card sug-apply-box" aria-live="polite">
              <label className="sug-apply">
                <input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} />{" "}
                <strong>{t("suggestions.apply.label")}</strong>
              </label>
              {selected.length === 0 ? null : counting.kind === "counting" ? (
                <p className="ws-muted">{t("rules.apply.counting")}</p>
              ) : matches ? (
                <p className="ws-muted">
                  {t(matches.count === 0 ? "suggestions.apply.nothing" : "suggestions.apply.text", {
                    without: matches.withoutCategory,
                    count: matches.count,
                  })}
                </p>
              ) : (
                <p className="ws-muted">{t("rules.apply.failed")}</p>
              )}
            </section>
          ) : null}
          {acceptError ? (
            <p className="rules-failure" role="alert">
              {acceptError}
            </p>
          ) : null}
          <div className="sug-bar" role="region" aria-label={t("suggestions.panel")}>
            <strong>
              {unsure.length === 0
                ? t("suggestions.panel.only", { selected: confidentPicked, total: confident.length })
                : step === "confident"
                  ? t("suggestions.panel.confident", {
                      selected: confidentPicked,
                      total: confident.length,
                      rest: counted(t, locale, "suggestions.rule", unsure.length),
                    })
                  : t("suggestions.panel.unsure", {
                      confident: confidentPicked,
                      picked: unsurePicked,
                      total: unsure.length,
                      rest: unsure.length - unsurePicked,
                    })}
            </strong>
            <div className="sug-bar-actions">
              {step === "unsure" && confident.length > 0 ? (
                <Button label={t("suggestions.panel.back")} onClick={() => setChosenStep("confident")} />
              ) : null}
              {step === "confident" && !last ? (
                <>
                  <Button
                    label={t("suggestions.panel.skip")}
                    onClick={() => {
                      choose(confident, false);
                      setChosenStep("unsure");
                    }}
                  />
                  <Button
                    variant="primary"
                    label={t("suggestions.panel.next")}
                    onClick={() => setChosenStep("unsure")}
                  />
                </>
              ) : (
                <Button
                  variant="primary"
                  label={counted(t, locale, "suggestions.panel.accept", selected.length)}
                  loading={busy}
                  {...none}
                  reasonSide="before"
                  onClick={() => void accept()}
                />
              )}
            </div>
          </div>
        </>
      ) : null}

      {open.kind === "upload" ? <HistoryUploadDialog onClose={() => setOpen({ kind: "none" })} /> : null}
      <ConfirmDialog
        open={open.kind === "delete"}
        onClose={() => setOpen({ kind: "none" })}
        title={t("history.delete.title")}
        text={t("history.delete.text")}
        closeLabel={t("shell.close")}
        cancelLabel={t("dialog.form.cancel")}
        confirmLabel={t("history.delete")}
        busyLabel={t("history.delete.busy")}
        busy={busy}
        error={deleteError}
        onConfirm={() => page.kind === "ready" && void remove(page.run)}
      />
      {editing ? (
        <RuleDialog
          rule={null}
          refs={refs}
          suggestion={{
            conditions:
              (edits.get(editing.ordinal)?.conditions as ConditionIn[] | undefined) ?? conditionsOf(editing),
            categoryId: edits.get(editing.ordinal)?.categoryId ?? editing.categoryId,
            tags: tagsOf(editing),
          }}
          onClose={() => setOpen({ kind: "none" })}
          onSuggestion={(body) => {
            // FR 9: the saved change touches only this row, which becomes ticked; no rule is created.
            setEdits((m) => new Map(m).set(editing.ordinal, body));
            setTouched((m) => new Map(m).set(editing.ordinal, true));
            setOpen({ kind: "none" });
          }}
        />
      ) : null}
    </>
  );
}

/** FR 18, FR 19, AC20, AC21: the check on the user's history, and the warning that the file's descriptions differ from the bank's. */
function Check({ view }: { view: NonNullable<Extract<Page, { kind: "ready" }>["view"]> }) {
  const { t, locale } = useI18n();
  const { check, existing } = view;
  const split = check?.split ?? null;
  const percent = (part: number, whole: number) => (whole > 0 ? Math.round((part * 100) / whole) : 0);
  return (
    <>
      {check ? (
        <section className="ws-card sug-check-card" aria-labelledby="sug-check-title">
          <h2 id="sug-check-title">{t("suggestions.check.title")}</h2>
          {split ? (
            split.status === "ready" &&
            split.covered !== null &&
            split.agreeing !== null &&
            split.from &&
            split.to ? (
              <p>
                {t("suggestions.check.split", {
                  from: formatDate(locale, split.from),
                  to: formatDate(locale, split.to),
                  coverage: percent(split.covered, split.rows),
                  match: percent(split.agreeing, split.covered),
                })}
              </p>
            ) : (
              <p className="ws-muted">
                {t("suggestions.check.splitShort", { minimum: split.minimum, count: split.rows })}
              </p>
            )
          ) : check.status === "ready" && check.covered !== null && check.agreeing !== null ? (
            <>
              <div className="sug-check-numbers">
                <p>
                  <strong>
                    {t("suggestions.check.coverage", { percent: percent(check.covered, check.rows) })}
                  </strong>
                  <span className="ws-muted">
                    {t("suggestions.check.coverage.hint", { rows: check.rows })}
                  </span>
                </p>
                <p>
                  <strong>
                    {t("suggestions.check.match", { percent: percent(check.agreeing, check.covered) })}
                  </strong>
                  <span className="ws-muted">{t("suggestions.check.match.hint")}</span>
                </p>
              </div>
              {/* A check made before the rolling one has no months: its basis is not this one. */}
              {check.months !== null ? (
                <p className="ws-muted">
                  {t("suggestions.check.basis", { months: check.months, max: check.maxMonths })}
                </p>
              ) : null}
            </>
          ) : (
            <p className="ws-muted">
              {t("suggestions.check.short", { minimum: check.minimum, count: check.rows })}
            </p>
          )}
        </section>
      ) : null}
      {existing?.descriptionsDiffer ? (
        <p className="sug-warning" role="status">
          <span aria-hidden="true">! </span>
          {counted(t, locale, "suggestions.warning.descriptions", existing.imported, {
            matched: String(existing.matched),
          })}
        </p>
      ) : null}
    </>
  );
}
