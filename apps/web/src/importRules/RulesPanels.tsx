import { useId, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Field, Segmented, Select } from "@willowsum/ui";
import { columnName } from "../import/OriginalPane.tsx";
import {
  countValidDates,
  countValidNumbers,
  listOf,
  roleOf,
  withDates,
  withFile,
  withNumbers,
  withSign,
  type DateOrder,
  type Recipe,
} from "./recipeModel.ts";

const ENCODINGS = [
  "auto",
  "utf-8",
  "utf-16le",
  "utf-16be",
  "windows-1251",
  "windows-1252",
  "cp866",
  "koi8-u",
];
const DELIMITERS = [
  ["auto", "auto"],
  [",", "comma"],
  [";", "semicolon"],
  ["\t", "tab"],
  ["|", "pipe"],
] as const;
const QUOTES = [
  ['"', "double"],
  ["'", "single"],
  ["none", "none"],
] as const;
const THOUSANDS = [
  [" ", "space"],
  [",", "comma"],
  [".", "dot"],
  ["'", "apostrophe"],
  ["none", "none"],
] as const;
const ORDERS: readonly DateOrder[] = ["dmy", "mdy", "ymd"];
const SIGNS = ["auto", "as-printed", "invert", "indicator"] as const;

const firstColumn = (r: Recipe, roles: readonly string[]): number | null =>
  r.columns?.find((c) => roles.includes(c.role))?.column ?? null;

/** The number text `n` of a field; an empty or non-numeric entry is no value (the server checks the range). */
const asCount = (text: string): number | undefined =>
  /^\d{1,5}$/.test(text.trim()) ? Number(text) : undefined;

/**
 * IMP-09@PoC FR 5, FR 10, AC3, AC7 (S-172): the panels «Файл», «Дати й числа» and «Знак». «Дати й числа» tells, for each
 * variant, how many of the values in the column are valid — counted over the rows shown (`sample`); the panels read
 * the recipe and call `onChange` with the new one. `errors` maps a field path to the server's localized error text.
 */
export function RulesPanels(props: {
  recipe: Recipe;
  onChange: (r: Recipe) => void;
  spreadsheet: boolean;
  /** The table's rows below the header, as cell lists. */
  sample: readonly (readonly string[])[];
  width: number;
  errors: Readonly<Record<string, string>>;
}) {
  const { recipe, onChange, spreadsheet, sample, errors } = props;
  const { t, locale } = useI18n();
  const number = (n: number) => new Intl.NumberFormat(locale).format(n);
  const f = recipe.file ?? {};
  const decimal = recipe.numbers?.decimalSeparator ?? ",";
  const thousands = recipe.numbers?.thousandsSeparator ?? " ";
  const sign = recipe.sign?.mode ?? "auto";
  const dateColumn = firstColumn(recipe, ["date"]);
  const amountColumn = firstColumn(recipe, ["amount", "debit", "credit"]);
  const cells = (c: number | null) =>
    c === null ? null : sample.map((r) => r[c - 1] ?? "").filter((x) => x !== "");
  const dates = cells(dateColumn);
  const amounts = cells(amountColumn);
  const nth = (valid: number, of: number) =>
    t("importRules.count", { valid: number(valid), total: number(of) });
  const num = (key: "skipRows" | "headerRow" | "footerRows", label: MessageKey) => (
    <Field
      label={t(label)}
      inputMode="numeric"
      value={f[key] === undefined || f[key] === null ? "" : String(f[key])}
      error={errors[`file.${key}`]}
      onChange={(v) => {
        const n = asCount(v);
        onChange(withFile(recipe, { [key]: n === undefined ? (key === "headerRow" ? null : undefined) : n }));
      }}
    />
  );
  const sel = (
    id: string,
    label: MessageKey,
    value: string,
    options: readonly [string, string][],
    path: string,
    set: (v: string) => void,
  ) => (
    <Select
      id={id}
      label={t(label)}
      value={value}
      error={errors[path]}
      options={options.map(([v, k]) => ({ value: v, label: t(`importRules.opt.${k}` as MessageKey) }))}
      onChange={set}
    />
  );
  const base = useId();
  const columnOptions = Array.from({ length: props.width }, (_, i) => ({
    value: String(i + 1),
    label: columnName(i),
  }));

  return (
    <div className="imr-panels">
      <fieldset className="imr-panel">
        <legend>{t("importRules.file.title")}</legend>
        {spreadsheet ? null : (
          <>
            {sel(
              `${base}e`,
              "importRules.file.encoding",
              f.encoding ?? "auto",
              ENCODINGS.map((e) => [e, e === "auto" ? "auto" : e]),
              "file.encoding",
              (v) => onChange(withFile(recipe, { encoding: v })),
            )}
            {sel(
              `${base}d`,
              "importRules.file.delimiter",
              f.delimiter ?? "auto",
              DELIMITERS.map(([v, k]) => [v, k]),
              "file.delimiter",
              (v) => onChange(withFile(recipe, { delimiter: v })),
            )}
            {sel(
              `${base}q`,
              "importRules.file.quote",
              f.quote ?? '"',
              QUOTES.map(([v, k]) => [v, k]),
              "file.quote",
              (v) => onChange(withFile(recipe, { quote: v })),
            )}
          </>
        )}
        {num("skipRows", "importRules.file.skipRows")}
        {num("headerRow", "importRules.file.headerRow")}
        {num("footerRows", "importRules.file.footerRows")}
      </fieldset>

      <fieldset className="imr-panel">
        <legend>{t("importRules.dates.title")}</legend>
        {dates === null ? (
          <p className="ws-muted imr-hint">{t("importRules.dates.noColumn")}</p>
        ) : (
          <>
            <span className="imr-sub" aria-hidden="true">
              {t("importRules.dates.order")}
            </span>
            <Segmented
              legend={t("importRules.dates.order")}
              value={recipe.dates?.order ?? ""}
              onChange={(v) => onChange(withDates(recipe, { order: v }))}
              options={ORDERS.map((o) => ({
                value: o,
                label: `${t(`importRules.dates.${o}` as MessageKey)} · ${nth(countValidDates(dates, o), dates.length)}`,
              }))}
            />
          </>
        )}
        {errors["dates.order"] ? (
          <p role="alert" className="imr-err">
            {t("state.error.title")} {errors["dates.order"]}
          </p>
        ) : null}
        {amounts === null ? (
          <p className="ws-muted imr-hint">{t("importRules.numbers.noColumn")}</p>
        ) : (
          <>
            <span className="imr-sub" aria-hidden="true">
              {t("importRules.numbers.decimal")}
            </span>
            <Segmented
              legend={t("importRules.numbers.decimal")}
              value={decimal}
              onChange={(v) => onChange(withNumbers(recipe, { decimalSeparator: v }))}
              options={[",", "."].map((d) => ({
                value: d,
                label: `${t(d === "," ? "importRules.numbers.comma" : "importRules.numbers.dot")} · ${nth(countValidNumbers(amounts, d, thousands), amounts.length)}`,
              }))}
            />
          </>
        )}
        <Select
          label={t("importRules.numbers.thousands")}
          value={thousands}
          error={errors["numbers.thousandsSeparator"]}
          options={THOUSANDS.map(([v, k]) => ({
            value: v,
            label: `${t(`importRules.opt.${k}` as MessageKey)}${amounts ? ` · ${nth(countValidNumbers(amounts, decimal, v), amounts.length)}` : ""}`,
          }))}
          onChange={(v) => onChange(withNumbers(recipe, { thousandsSeparator: v }))}
        />
      </fieldset>

      <fieldset className="imr-panel">
        <legend>{t("importRules.sign.title")}</legend>
        <Select
          label={t("importRules.sign.mode")}
          value={sign}
          error={errors["sign.mode"]}
          options={SIGNS.map((m) => ({ value: m, label: t(`importRules.sign.${m}` as MessageKey) }))}
          onChange={(v) => onChange(withSign(recipe, { mode: v }))}
        />
        {sign === "indicator" ? (
          <>
            <Select
              label={t("importRules.sign.column")}
              value={recipe.sign?.column ? String(recipe.sign.column) : ""}
              error={errors["sign.column"]}
              options={columnOptions.filter((o) => roleOf(recipe, Number(o.value)) !== "amount")}
              onChange={(v) => onChange(withSign(recipe, { column: Number(v) }))}
            />
            <ListField
              label={t("importRules.sign.out")}
              hint={t("importRules.sign.hint")}
              initial={(recipe.sign?.outValues ?? []).join(", ")}
              error={errors["sign.outValues"]}
              onList={(list) => onChange(withSign(recipe, { outValues: list }))}
            />
            <ListField
              label={t("importRules.sign.in")}
              hint={t("importRules.sign.hint")}
              initial={(recipe.sign?.inValues ?? []).join(", ")}
              error={errors["sign.inValues"]}
              onList={(list) => onChange(withSign(recipe, { inValues: list }))}
            />
          </>
        ) : null}
      </fieldset>
    </div>
  );
}

/** A list typed as text: the commas and spaces being typed stay in the field; the recipe gets the cleaned list. */
function ListField(props: {
  label: string;
  hint: string;
  initial: string;
  error: string | undefined;
  onList: (list: string[]) => void;
}) {
  const [text, setText] = useState(props.initial);
  return (
    <Field
      label={props.label}
      hint={props.hint}
      value={text}
      error={props.error}
      onChange={(v) => {
        setText(v);
        props.onList(listOf(v));
      }}
    />
  );
}
