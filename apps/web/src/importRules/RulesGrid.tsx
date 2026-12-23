import { useId } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Button, ChoiceCard, ChoiceGroup, EmptyState, ErrorState, Select, Skeleton } from "@willowsum/ui";
import { columnName } from "../import/OriginalPane.tsx";
import { TABLE_ROWS, type Failed } from "./rulesApi.ts";
import { COLUMN_ROLES, roleOf, type Recipe } from "./recipeModel.ts";
import type { Grid, Loaded } from "./useRulesData.ts";

/** A button that is off says why beside it (DS-06 AC7). */
const off = (disabled: boolean, disabledReason: string) =>
  disabled ? { disabled: true as const, disabledReason } : {};

/** The longest column name that is never cut (the CSS cuts at 14em). */
const WHOLE_NAME = 16;

export const roleKey = (role: string): MessageKey => `importRules.role.${role}` as MessageKey;

/**
 * IMP-09@PoC FR 2, FR 3, FR 4, FR 12, AC9, AC10 (S-172, canvas PocMoneyImportRules): the first rows of the file as a grid like
 * in a spreadsheet — column letters, row numbers, the header row, the sheet and «показано N з M рядків». Above each column
 * the list of its role (the ignored columns are grey and say «Ігнорувати»); a row number picks the row to mark as the
 * header, the start of the table or a totals row. The cells are text as they come; nothing here logs them.
 */
export function RulesGrid(props: {
  state: Loaded<Grid> | { kind: "missing" };
  recipe: Recipe;
  name: string;
  spreadsheet: boolean;
  selected: number | null;
  /** The columns whose rule the server refused, for the field highlight (FR 10). */
  invalid: ReadonlySet<number>;
  /** IMP-06@main-flows FR 1: the role the reading gives each column (1-based); shown where the person chose none. */
  detected: ReadonlyMap<
    number,
    { role: string; part: "day" | "month" | "year" | null; header?: string | null }
  >;
  onSelect: (row: number | null) => void;
  onRole: (column: number, role: string) => void;
  onSheet: (sheet: string) => void;
  onPage: (from: number) => void;
  onRetry: () => void;
  onMark: (kind: "header" | "start" | "footer", row: number) => void;
  failureText: (f: Failed) => string;
}) {
  const { state, recipe, selected } = props;
  const { t, locale } = useI18n();
  const titleId = useId();
  const number = (n: number) => new Intl.NumberFormat(locale).format(n);
  const head = (
    <h2 id={titleId} className="imr-h">
      {t("importRules.grid.title", { name: props.name })}
    </h2>
  );

  if (state.kind === "loading")
    return (
      <section aria-labelledby={titleId} className="imr-block">
        {head}
        <div role="status" aria-busy="true" aria-label={t("importRules.grid.loading")}>
          <Skeleton variant="row" lines={6} />
        </div>
      </section>
    );
  if (state.kind === "error")
    return (
      <section aria-labelledby={titleId} className="imr-block">
        {head}
        <ErrorState
          placement="block"
          text={props.failureText(state.failed)}
          code={state.failed.kind === "problem" ? state.failed.supportId : undefined}
          onRetry={props.onRetry}
        />
      </section>
    );
  if (state.kind === "missing")
    return (
      <section aria-labelledby={titleId} className="imr-block">
        {head}
        <ErrorState placement="block" text={t("importRules.grid.missing")} onRetry={props.onRetry} />
      </section>
    );

  const g = state.data;
  if (g.rows.length === 0 && g.from === 1)
    return (
      <section aria-labelledby={titleId} className="imr-block">
        {head}
        <EmptyState
          placement="area"
          icon="documents"
          title={t("importRules.grid.empty")}
          text={t("importRules.grid.empty.text")}
        />
      </section>
    );

  const header = recipe.file?.headerRow ?? null;
  const last = g.rows.length > 0 ? g.rows[g.rows.length - 1]!.row : g.from - 1;
  const total = g.totalRows ?? last;
  const cols = Array.from({ length: g.columns }, (_, c) => c + 1);
  const sheetOptions = g.sheets.map((s) => ({ value: s, label: s }));
  // IMP-06@main-flows FR 1, IMP-09@main-flows FR 2: a column the system reads as a part of a date shows that, as a
  // read-only current value (a recipe stores no date part); any role the person picks replaces it.
  const partOf = (c: number) => (roleOf(recipe, c) === "" ? (props.detected.get(c)?.part ?? null) : null);
  const roleAt = (c: number) => {
    const part = partOf(c);
    return part !== null ? `part-${part}` : roleOf(recipe, c) || (props.detected.get(c)?.role ?? "");
  };
  const roleOptions = COLUMN_ROLES.map((r) => (
    <option key={r} value={r}>
      {t(roleKey(r))}
    </option>
  ));

  return (
    <section aria-labelledby={titleId} className="imr-block">
      {head}
      <div className="imr-tools">
        {props.spreadsheet && sheetOptions.length > 0 ? (
          <Select
            className="imr-sheet"
            label={t("importRules.grid.sheet")}
            value={recipe.file?.sheet ?? g.sheet ?? ""}
            options={sheetOptions}
            onChange={(s) => {
              props.onSelect(null);
              props.onSheet(s);
            }}
          />
        ) : null}
        <div className="imr-pager" role="group" aria-label={t("importRules.grid.pager")}>
          <Button
            label={t("importRules.grid.prev")}
            variant="secondary"
            {...off(g.from <= 1, t("importRules.grid.prev.why"))}
            onClick={() => props.onPage(Math.max(g.from - TABLE_ROWS, 1))}
          />
          <Button
            label={t("importRules.grid.next")}
            variant="secondary"
            {...off(last >= total, t("importRules.grid.next.why"))}
            onClick={() => props.onPage(g.from + TABLE_ROWS)}
          />
        </div>
      </div>

      <div className="imp-orig-scroll" role="region" aria-label={t("importRules.grid.label")} tabIndex={0}>
        <ChoiceGroup
          mode="select"
          clearable
          label={t("importRules.grid.label")}
          value={selected === null ? null : String(selected)}
          onChange={(v) => props.onSelect(v === null ? null : Number(v))}
        >
          <table className="imp-orig-grid imr-grid">
            <thead>
              <tr>
                <th scope="col" className="imp-orig-corner" />
                {cols.map((c) => {
                  // The file's own name of the column, from the same reading as «Як система прочитала колонки».
                  const name = props.detected.get(c)?.header;
                  return (
                    <th key={c} scope="col" data-ignored={roleAt(c) === "ignore" || undefined}>
                      <span className="imr-col-letter">{columnName(c - 1)}</span>
                      {name ? (
                        // A name that may be cut is a tab stop: on focus it is shown whole.
                        <span
                          className="imr-col-name"
                          title={name}
                          tabIndex={name.length > WHOLE_NAME ? 0 : undefined}
                        >
                          {name}
                        </span>
                      ) : null}
                    </th>
                  );
                })}
              </tr>
              <tr>
                <th scope="col" className="imp-orig-corner">
                  <span className="ws-visually-hidden">{t("importRules.grid.role")}</span>
                </th>
                {cols.map((c) => {
                  const role = roleAt(c);
                  return (
                    <td key={c} className="imr-role-cell" data-ignored={role === "ignore" || undefined}>
                      <select
                        className="auth-input imr-role"
                        aria-label={t("importRules.role.label", { column: columnName(c - 1) })}
                        aria-invalid={props.invalid.has(c) || undefined}
                        value={role}
                        onChange={(e) => props.onRole(c, e.target.value)}
                      >
                        <option value="">{t("importRules.role.none")}</option>
                        {partOf(c) !== null ? (
                          <option value={`part-${partOf(c)}`}>
                            {t("importRules.role.partBySystem", {
                              part: t(`importRules.reading.part.${partOf(c)}` as MessageKey),
                            })}
                          </option>
                        ) : null}
                        {roleOptions}
                      </select>
                    </td>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {g.rows.map((r) => (
                <tr
                  key={r.row}
                  data-selected={r.row === selected || undefined}
                  data-header={r.row === header || undefined}
                >
                  <th scope="row">
                    <ChoiceCard
                      kind="number"
                      value={String(r.row)}
                      aria-label={t("importRules.row.pick", { row: number(r.row) })}
                    >
                      {number(r.row)}
                    </ChoiceCard>
                  </th>
                  {cols.map((c) => (
                    <td key={c} data-ignored={roleAt(c) === "ignore" || undefined}>
                      {r.cells[c - 1] ?? ""}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </ChoiceGroup>
      </div>

      <p className="imr-caption ws-muted" role="status">
        {t("importRules.grid.shown", { count: number(g.rows.length), total: number(total) })}
        {header !== null ? ` · ${t("importRules.grid.header", { row: number(header) })}` : ""}
      </p>
      {g.width > g.columns ? (
        <p className="imp-note ws-muted">
          {t("importOriginal.cut", { columns: number(g.columns), width: number(g.width) })}
        </p>
      ) : null}

      <div className="imr-mark" role="group" aria-label={t("importRules.mark.label")}>
        <span className="imr-mark-row">
          {selected === null
            ? t("importRules.mark.none")
            : t("importRules.mark.row", { row: number(selected) })}
        </span>
        {(["header", "start", "footer"] as const).map((k) => (
          <Button
            key={k}
            label={t(`importRules.mark.${k}` as MessageKey)}
            variant="secondary"
            {...off(selected === null, t("importRules.mark.why"))}
            onClick={() => (selected === null ? undefined : props.onMark(k, selected))}
          />
        ))}
      </div>
    </section>
  );
}
