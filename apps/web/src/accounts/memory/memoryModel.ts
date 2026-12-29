import type { paths } from "@willowsum/api-contract";
import type { MessageKey, Translate } from "@willowsum/i18n";

/** Account memory as the web reads it (ENG-09@engine FR 6, FR 13): the list's formats and what a person changes. */
export type Format =
  paths["/v1/import/accounts/{accountId}/formats"]["get"]["responses"]["200"]["content"]["application/json"]["items"][number];
export type Field = Format["fields"][number];
export type FieldName = Field["field"];
export type Affected =
  paths["/v1/import/accounts/{accountId}/formats/{formatId}/affected-imports"]["get"]["responses"]["200"]["content"]["application/json"]["items"][number];

/** What a person chose for one field: a value on its columns, or «питати щоразу». */
export type Draft = { readonly ask: true } | { readonly value: unknown; readonly columns: number[] };

/** The remembered or chosen «Сума»: one column or two, and which. */
export type Sum = { readonly value: unknown; readonly columns: readonly number[] };

export type Side = "in" | "out";
export type Meaning = "passed" | "pending" | "void";
export type Direction =
  { rule: "as-marked" | "reversed" | "columns" } | { rule: "type"; types: { value: string; side: Side }[] };
export type CurrencyValue = { kind: "one"; code: string } | { kind: "by-row"; rest: string | null };
export type State = { value: string; meaning: Meaning };

export const ENCODINGS = ["utf-8", "utf-16le", "utf-16be", "windows-1251", "windows-1252", "cp866", "koi8-u"];
export const DELIMITERS = [",", ";", "\t", "|"] as const;

export const fieldName = (t: Translate, name: FieldName): string =>
  t(`accountMemory.field.${name}` as MessageKey);

export function columnName(t: Translate, format: Format, column: number): string {
  const name = format.columns.find((c) => c.column === column)?.name;
  return name
    ? t("accountMemory.column.named", { name })
    : t("accountMemory.column.numbered", { number: String(column) });
}

/**
 * The choices as they stand on the formats just read, whose columns may be numbered anew: a column is found by its name.
 * A choice goes when its column has no name, has a namesake or is gone, when its format is gone, and a choice of roles
 * when the number of columns changed (the new one would have no role).
 */
export function movedDrafts(
  was: readonly Format[],
  now: readonly Format[],
  drafts: Readonly<Record<string, Draft>>,
): Record<string, Draft> {
  const moved = ([key, draft]: [string, Draft]): [string, Draft][] => {
    const [id, name] = key.split(":");
    const from = was.find((f) => f.id === id);
    const to = now.find((f) => f.id === id && f.fields.some((x) => x.field === name));
    if (!from || !to) return [];
    if ("ask" in draft || JSON.stringify(from.columns) === JSON.stringify(to.columns)) return [[key, draft]];
    if (name === "roles" && from.columns.length !== to.columns.length) return [];
    const columns = draft.columns.flatMap((column) => {
      const title = from.columns.find((c) => c.column === column)?.name;
      const named = (f: Format) => f.columns.filter((c) => c.name === title);
      return title && named(from).length === 1 && named(to).length === 1 ? [named(to)[0]!.column] : [];
    });
    return columns.length === draft.columns.length ? [[key, { ...draft, columns }]] : [];
  };
  return Object.fromEntries(Object.entries(drafts).flatMap(moved));
}

export const delimiterKey = (d: string): MessageKey =>
  `accountMemory.delimiter.${d === "," ? "comma" : d === ";" ? "semicolon" : d === "\t" ? "tab" : "pipe"}`;

export const encodingName = (code: string): string =>
  code.replace(/^utf|^windows|^cp|^koi8/, (m) => (m === "windows" ? "Windows" : m.toUpperCase()));

/** A remembered value in a person's words; `columns` are those the value stands on. */
export function valueText(
  t: Translate,
  format: Format,
  name: FieldName,
  value: unknown,
  columns: readonly number[],
): string {
  const of = (key: string) => t(`accountMemory.${key}` as MessageKey);
  switch (name) {
    case "encoding":
      return encodingName(String(value));
    case "delimiter":
      return t(delimiterKey(String(value)));
    case "headerRows":
      return String(value);
    case "dateOrder":
    case "amount":
    case "balance":
    case "fee":
    case "balanceMeaning":
      return of(`${name}.${String(value)}`);
    case "number":
      return of(value === "." ? "number.dot" : "number.comma");
    case "primaryDate":
      return columns.map((c) => columnName(t, format, c)).join(", ");
    case "direction": {
      const d = value as Direction;
      return d.rule === "type"
        ? d.types.map((w) => `«${w.value}»: ${of(`side.${w.side}`)}`).join(", ")
        : of(`direction.${d.rule}`);
    }
    case "currency": {
      const c = value as CurrencyValue;
      if (c.kind === "one") return c.code;
      return c.rest ? t("accountMemory.currency.byRowRest", { code: c.rest }) : of("currency.byRow");
    }
    case "states":
      return (value as State[]).map((s) => `«${s.value}»: ${of(`state.${s.meaning}`)}`).join(", ");
    case "roles":
      return (value as string[])
        .map(
          (role, i) =>
            `${columnName(t, format, columns[i]!)}: ${t(`importRules.role.${role}` as MessageKey)}`,
        )
        .join("; ");
  }
}
