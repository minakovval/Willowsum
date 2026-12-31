import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner, Button, ErrorState, Skeleton, Stepper, WizardBarFrame } from "@willowsum/ui";
import { stepHref, useWizardRow } from "../import/useStepRow.ts";
import { type RulesOrigin } from "../routing/routes.ts";
import { EngineColumns } from "../import/engine/EngineColumns.tsx";
import { failureText } from "../importTemplates/TemplatesPage.tsx";
import { ColumnReading, UnreadBlock } from "./ColumnReading.tsx";
import { CheckDialog } from "./CheckDialog.tsx";
import { LivePreview } from "./LivePreview.tsx";
import { RulesGrid } from "./RulesGrid.tsx";
import { RulesPanels } from "./RulesPanels.tsx";
import { SaveTemplateDialog } from "./SaveTemplateDialog.tsx";
import {
  columnOfPath,
  markFooter,
  markHeader,
  markStart,
  withFile,
  withRole,
  type Recipe,
  type RecipeProblem,
} from "./recipeModel.ts";
import type { Failed } from "./rulesApi.ts";
import { useFileContext, useLivePreview, useRawTable, type FileContext } from "./useRulesData.ts";
import "../import/import.css";
import "../importTemplates/importTemplates.css";
import "./importRules.css";

/** The steps of the wizard above the editor: the real row, the step the editor was opened from as the current one. */
function Steps({ batchId, origin }: { batchId: string; origin: RulesOrigin }) {
  const { t } = useI18n();
  const { row, steps } = useWizardRow(t, batchId, origin);
  return (
    <Stepper
      size="page"
      steps={steps}
      label={t("import.steps.label")}
      onSelect={(i) => {
        const r = row[i];
        // As on «Файли»: a later «Категорії» marked «!» (IMP-08@main-flows AC 26) opens from the row too.
        const marked = r?.id === "categories" && steps[i]?.state === "error";
        if (r && (marked || i < row.findIndex((x) => x.id === origin)))
          window.location.assign(stepHref(batchId, r.id));
      }}
    />
  );
}

const failedText = (t: ReturnType<typeof useI18n>["t"]) => (f: Failed) =>
  failureText(t, f, {
    error: "importRules.grid.error",
    tooMany: "reparse.error.rateLimit",
    tooManyNoWait: "reparse.error.rateLimitNoWait",
  });

/**
 * IMP-09@PoC FR 1–12, AC1–AC4, AC6–AC10 (S-172, canvas PocMoneyImportRules; wave 2 row 141): «Правила розбору» — the file
 * as a grid, the roles above the columns, the panels «Файл», «Дати й числа» and «Знак», the live result under them, and
 * «Зберегти як шаблон» / «Перевірити на всьому файлі». The recipe lives here as one object; every change is sent to the
 * live preview. `templateId` is the template the editor opens with (FR 9: a changed format is warned about at once).
 */
export function RulesEditor({
  batchId,
  fileId,
  templateId,
  origin = "files",
  onBack,
  onApplied,
  onUnsaved,
  onLeave,
}: {
  batchId: string;
  fileId: string;
  templateId: string | null;
  /** The step the editor was opened from. */
  origin?: RulesOrigin | undefined;
  onBack: () => void;
  onApplied: () => void;
  /**
   * UX-09@PoC AC6: the editor's recipe differs from the one it opened with (unsaved local changes) — the save that «Зберегти»
   * of the wizard's «Зберегти зміни?» runs; `null` — nothing unsaved, «×» closes at once.
   */
  onUnsaved?: ((save: (() => void) | null) => void) | undefined;
  /** Leaves the wizard after «Зберегти» of «Зберегти зміни?» applied the recipe. */
  onLeave?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const { state, retry } = useFileContext(batchId, fileId, templateId);
  if (state.kind === "loading")
    return (
      <div className="imr" aria-busy="true">
        <Steps batchId={batchId} origin={origin} />
        <div role="status" aria-label={t("importRules.loading")}>
          <Skeleton variant="row" lines={8} />
        </div>
      </div>
    );
  if (state.kind === "error")
    return (
      <div className="imr">
        <Steps batchId={batchId} origin={origin} />
        <ErrorState
          placement="block"
          text={failedText(t)(state.failed)}
          code={state.failed.kind === "problem" ? state.failed.supportId : undefined}
          onRetry={retry}
        />
        <Button
          label={t(origin === "review" ? "importRules.back" : "importResult.toFiles")}
          variant="secondary"
          onClick={onBack}
        />
      </div>
    );
  return (
    <Loaded
      origin={origin}
      ctx={state.data}
      batchId={batchId}
      fileId={fileId}
      onBack={onBack}
      onApplied={onApplied}
      onUnsaved={onUnsaved}
      onLeave={onLeave}
    />
  );
}

function Loaded({
  ctx,
  origin,
  batchId,
  fileId,
  onBack,
  onApplied,
  onUnsaved,
  onLeave,
}: {
  ctx: FileContext;
  origin: RulesOrigin;
  batchId: string;
  fileId: string;
  onBack: () => void;
  onApplied: () => void;
  onUnsaved?: ((save: (() => void) | null) => void) | undefined;
  onLeave?: (() => void) | undefined;
}) {
  const { t } = useI18n();
  const [recipe, setRecipe] = useState<Recipe>(ctx.initial);
  const [selected, setSelected] = useState<number | null>(null);
  const [problems, setProblems] = useState<readonly RecipeProblem[]>([]);
  const [dialog, setDialog] = useState<"check" | "save" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const raw = useRawTable(batchId, fileId, ctx.spreadsheet, recipe);
  const live = useLivePreview(batchId, fileId, recipe);
  const reading = live.reading;
  const detected = useMemo(
    () =>
      new Map(
        (reading?.columns ?? []).map((c) => [c.column, { role: c.role, part: c.part, header: c.header }]),
      ),
    [reading],
  );
  const edit = useCallback((r: Recipe) => {
    setRecipe(r);
    setSaved(null);
  }, []);

  // UX-09@PoC AC6: «Зберегти» of «Зберегти зміни?» saves the recipe the usual way — the whole-file check and its
  // confirmation (IMP-09 FR 7), never a silent write — and the wizard closes once it is applied; «Скасувати» of the check
  // keeps the editor open.
  const leaveAfter = useRef(false);
  const dirty = useMemo(() => JSON.stringify(recipe) !== JSON.stringify(ctx.initial), [recipe, ctx.initial]);
  const saveAndLeave = useCallback(() => {
    leaveAfter.current = true;
    setProblems([]);
    setDialog("check");
  }, []);
  useEffect(() => {
    if (!onUnsaved) return;
    onUnsaved(dirty ? saveAndLeave : null);
    return () => onUnsaved(null);
  }, [dirty, onUnsaved, saveAndLeave]);

  // FR 10: the errors of the live preview, a check or a save, as one list; a field shows its own.
  const shown: readonly RecipeProblem[] = live.state.kind === "invalid" ? live.state.problems : problems;
  const errors = useMemo(() => {
    const by: Record<string, string> = {};
    for (const p of shown) by[p.path] = t(errorKey(p.code));
    return by;
  }, [shown, t]);
  const invalid = useMemo(
    () => new Set(shown.flatMap((p) => columnOfPath(recipe, p.path) ?? [])),
    [shown, recipe],
  );

  const rows = raw.grid.kind === "ready" ? raw.grid.data.rows : [];
  const skip = Math.max(recipe.file?.headerRow ?? 0, recipe.file?.skipRows ?? 0);
  const sample = rows.filter((r) => r.row > skip).map((r) => r.cells);
  const width = raw.grid.kind === "ready" ? raw.grid.data.columns : 0;
  const total = raw.grid.kind === "ready" ? (raw.grid.data.totalRows ?? 0) : 0;

  return (
    <div
      className="imr"
      onKeyDown={(e) => {
        if (e.key === "Escape" && selected !== null && dialog === null) setSelected(null);
      }}
    >
      <Steps batchId={batchId} origin={origin} />
      <header className="imr-head">
        <h1 className="imr-title">{t("importRules.title")}</h1>
        <p className="imr-lead ws-muted">{t("importRules.lead")}</p>
      </header>

      {ctx.formatChanged ? (
        <Banner
          tone="warning"
          title={t("importRules.formatChanged.title")}
          text={t("importRules.formatChanged.text")}
        />
      ) : null}

      {saved ? <Banner tone="success" title={t("importRules.saved", { name: saved })} /> : null}

      {shown.length > 0 ? (
        <Banner tone="error" title={t("importRules.errors.title")}>
          <ul className="imr-errors">
            {shown.map((p, i) => (
              <li key={`${p.path}-${i}`}>
                {t(errorKey(p.code))}
                {p.path ? ` ${t("importRules.errors.field", { path: p.path })}` : ""}
              </li>
            ))}
          </ul>
        </Banner>
      ) : null}

      {ctx.engine ? <EngineColumns tables={ctx.engine} /> : null}
      {reading && !ctx.engine ? <ColumnReading columns={reading.columns} recipe={recipe} /> : null}
      {reading ? <UnreadBlock unread={reading.unread} /> : null}

      <RulesGrid
        state={raw.grid}
        recipe={recipe}
        name={ctx.name}
        spreadsheet={ctx.spreadsheet}
        selected={selected}
        invalid={invalid}
        detected={detected}
        onSelect={setSelected}
        onRole={(c, role) => edit(withRole(recipe, c, role))}
        onSheet={(sheet) => {
          raw.setFrom(1);
          edit(withFile(recipe, { sheet }));
        }}
        onPage={raw.setFrom}
        onRetry={raw.retry}
        onMark={(kind, row) =>
          edit(
            kind === "header"
              ? markHeader(recipe, row)
              : kind === "start"
                ? markStart(recipe, row)
                : markFooter(recipe, row, total),
          )
        }
        failureText={failedText(t)}
      />

      <RulesPanels
        recipe={recipe}
        onChange={edit}
        spreadsheet={ctx.spreadsheet}
        sample={sample}
        width={width}
        errors={errors}
      />

      <LivePreview
        state={live.state}
        systemRoles={reading?.columns.some((c) => c.role !== "ignore" || c.part !== null) ?? false}
        onRetry={live.retry}
      />

      <WizardBarFrame>
        <Button label={t("importRules.cancel")} variant="secondary" onClick={onBack} />
        <div className="ws-wizard-bar-actions">
          <Button label={t("importRules.save.open")} variant="secondary" onClick={() => setDialog("save")} />
          <Button
            label={t("importRules.check.open")}
            variant="primary"
            onClick={() => {
              setProblems([]);
              setDialog("check");
            }}
          />
        </div>
      </WizardBarFrame>

      {dialog === "check" ? (
        <CheckDialog
          batchId={batchId}
          fileId={fileId}
          recipe={recipe}
          formatChanged={ctx.formatChanged}
          onClose={() => {
            leaveAfter.current = false;
            setDialog(null);
          }}
          onInvalid={setProblems}
          onDone={() => {
            setDialog(null);
            if (leaveAfter.current && onLeave) onLeave();
            else onApplied();
          }}
        />
      ) : null}
      {dialog === "save" ? (
        <SaveTemplateDialog
          recipe={recipe}
          accountId={ctx.accountId}
          signature={ctx.signature}
          onClose={() => setDialog(null)}
          onInvalid={setProblems}
          onSaved={(name) => {
            setDialog(null);
            setSaved(name);
          }}
        />
      ) : null}
    </div>
  );
}

const CODES = [
  "RECIPE_NOT_JSON",
  "RECIPE_TOO_LARGE",
  "RECIPE_TOO_DEEP",
  "UNSUPPORTED_SCHEMA_VERSION",
  "UNKNOWN_FIELD",
  "MISSING_FIELD",
  "INVALID_VALUE",
  "TOO_MANY_COLUMN_RULES",
  "TOO_MANY_PATTERNS",
  "DUPLICATE_COLUMN_RULE",
  "INCOMPLETE_RULE",
  "UNSAFE_PATTERN",
  "INVALID_PATTERN",
  "GROUP_OUT_OF_RANGE",
  "INVALID_CHARACTER",
];
/** FR 10: the localized text of a recipe error code; a code this client does not know gets the generic text. */
const errorKey = (code: string): MessageKey =>
  (CODES.includes(code) ? `importRules.error.${code}` : "importRules.error.INVALID_VALUE") as MessageKey;
