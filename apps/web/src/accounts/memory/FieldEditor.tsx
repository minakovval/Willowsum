import { useState } from "react";
import { useT, type MessageKey } from "@willowsum/i18n";
import { Button, ChoiceCard, ChoiceGroup, Field as TextField, Select } from "@willowsum/ui";
import { COLUMN_ROLES } from "../../importRules/recipeModel.ts";
import {
  columnName,
  DELIMITERS,
  delimiterKey,
  encodingName,
  ENCODINGS,
  fieldName,
  valueText,
  type CurrencyValue,
  type Direction,
  type Draft,
  type Field,
  type Format,
  type State,
  type Sum,
} from "./memoryModel.ts";

/** Fields where the choice itself says how many columns there are. */
const FIXED = ["primaryDate", "amount", "balance", "fee", "currency"];
/** Fields whose value stands on a column (the server takes no value without one). */
const ON_COLUMNS = ["dateOrder", "number", "direction", "balanceMeaning", "states"];

/**
 * ENG-09@engine FR 13: the control of one remembered field. «Готово» hands the choice to the page, which saves it;
 * nothing is sent from here.
 */
export function FieldEditor({
  format,
  field,
  draft,
  sum,
  sumDrafted,
  onDone,
  onClose,
}: {
  format: Format;
  field: Field;
  draft: Draft | undefined;
  /** «Сума» of this format, an unsaved choice counted, and whether there is one. */
  sum: Sum | null;
  sumDrafted: boolean;
  onDone: (draft: Draft) => void;
  onClose: () => void;
}) {
  const t = useT();
  const start = draft && !("ask" in draft) ? draft : field;
  const [value, setValue] = useState<unknown>(start.value);
  const [columns, setColumns] = useState<readonly number[]>(start.columns);
  const name = field.field;
  const label = fieldName(t, name);

  const columnSelect = (at: number, caption: string) => (
    <Select
      key={at}
      label={caption}
      value={String(columns[at] ?? "")}
      options={format.columns.map((c) => ({
        value: String(c.column),
        label: columnName(t, format, c.column),
      }))}
      onChange={(v) => {
        const next = [...columns];
        next[at] = Number(v);
        setColumns(next);
      }}
    />
  );
  const choice = (
    options: readonly string[],
    current: string | null,
    pick: (v: string) => void,
    text: (v: string) => string,
  ) => (
    <ChoiceGroup mode="select" label={label} value={current} onChange={(v) => v !== null && pick(v)}>
      <div className="acm-variants">
        {options.map((o) => (
          <ChoiceCard key={o} value={o}>
            {text(o)}
          </ChoiceCard>
        ))}
      </div>
    </ChoiceGroup>
  );
  const simple = (options: readonly string[]) =>
    choice(options, value === null || value === undefined ? null : String(value), setValue, (o) =>
      valueText(t, format, name, o, []),
    );
  const word = (key: string) => t(`accountMemory.${key}` as MessageKey);

  let control;
  let need = 0;
  switch (name) {
    case "encoding":
      control = (
        <Select
          label={label}
          value={String(value ?? "")}
          onChange={setValue}
          options={ENCODINGS.map((e) => ({ value: e, label: encodingName(e) }))}
        />
      );
      break;
    case "delimiter":
      control = choice(DELIMITERS, (value as string | null) ?? null, setValue, (d) => t(delimiterKey(d)));
      break;
    case "headerRows":
      control = (
        <TextField
          label={label}
          inputMode="numeric"
          value={value === null || value === undefined ? "" : String(value)}
          onChange={(v) =>
            setValue(/^\d{1,3}$/.test(v) && Number(v) <= 100 ? Number(v) : v === "" ? null : value)
          }
        />
      );
      break;
    case "dateOrder":
      control = simple(["dmy", "mdy", "ymd"]);
      break;
    case "number":
      control = simple([".", ","]);
      break;
    case "balanceMeaning":
      control = simple(["money", "debt"]);
      break;
    case "primaryDate":
      need = 1;
      control = columnSelect(0, label);
      break;
    case "amount":
      need = value === "debit-credit" ? 2 : value === "single" ? 1 : 0;
      control = (
        <>
          {choice(
            ["single", "debit-credit"],
            (value as string | null) ?? null,
            (v) => {
              setValue(v);
              setColumns(columns.slice(0, v === "single" ? 1 : 2));
            },
            (o) => valueText(t, format, name, o, []),
          )}
          <div className="acm-row">
            {value === "debit-credit"
              ? [columnSelect(0, word("column.debit")), columnSelect(1, word("column.credit"))]
              : value === "single"
                ? columnSelect(0, word("column.amount"))
                : null}
          </div>
        </>
      );
      break;
    case "balance":
    case "fee": {
      const none = value === "none";
      need = none ? 0 : 1;
      control = (
        <>
          {simple(name === "balance" ? ["printed", "none"] : ["included", "separate", "none"])}
          {none || !value ? null : columnSelect(0, word(`column.${name}`))}
        </>
      );
      break;
    }
    case "direction": {
      const d = value as Direction | null;
      const was = field.value as Direction | null;
      // A rule of words is offered where the memory has its words; of two columns also where the sum stands on two.
      const rules = [
        "as-marked",
        "reversed",
        ...(was?.rule === "type" ? ["type"] : []),
        ...(was?.rule === "columns" || sum?.value === "debit-credit" ? ["columns"] : []),
      ];
      control = (
        <>
          {choice(
            rules,
            d?.rule ?? null,
            (rule) => {
              setValue(rule === was?.rule ? was : { rule });
              // Words stand on their own column; a rule of signs or of two columns stands on the sum's.
              const moved = rule !== was?.rule || rule === "columns" || sumDrafted;
              const amounts = rule !== "type" && moved ? (sum?.columns ?? []) : [];
              setColumns(amounts.length > 0 ? amounts : field.columns);
            },
            (rule) => word(`direction.${rule}`),
          )}
          {d?.rule === "type" ? (
            <div className="acm-row">
              {d.types.map((w, i) => (
                <Select
                  key={w.value}
                  label={t("accountMemory.wordSide", { word: w.value })}
                  value={w.side}
                  options={["out", "in"].map((s) => ({ value: s, label: word(`side.${s}`) }))}
                  onChange={(side) =>
                    setValue({ rule: "type", types: d.types.map((x, j) => (i === j ? { ...x, side } : x)) })
                  }
                />
              ))}
            </div>
          ) : null}
        </>
      );
      break;
    }
    case "currency": {
      const c = value as CurrencyValue | null;
      const byRow = c?.kind === "by-row";
      need = byRow ? 1 : 0;
      control = (
        <>
          <Select
            label={label}
            value={byRow ? "by-row" : (c?.code ?? "")}
            options={[
              { value: "by-row", label: word("currency.byRow") },
              ...Intl.supportedValuesOf("currency").map((x) => ({ value: x, label: x })),
            ]}
            onChange={(v) => {
              setValue(v === "by-row" ? { kind: "by-row", rest: null } : { kind: "one", code: v });
              setColumns([]);
            }}
          />
          {byRow ? columnSelect(0, word("column.currency")) : null}
        </>
      );
      break;
    }
    case "states": {
      const states = (value as State[] | null) ?? [];
      control = (
        <div className="acm-row">
          {states.map((s, i) => (
            <Select
              key={s.value}
              label={t("accountMemory.wordMeaning", { word: s.value })}
              value={s.meaning}
              options={["passed", "pending", "void"].map((m) => ({ value: m, label: word(`state.${m}`) }))}
              onChange={(meaning) => setValue(states.map((x, j) => (i === j ? { ...x, meaning } : x)))}
            />
          ))}
        </div>
      );
      break;
    }
    case "roles": {
      const roles = (value as string[] | null) ?? [];
      control = (
        <div className="acm-row">
          {roles.map((role, i) => (
            <Select
              key={columns[i]}
              label={t("accountMemory.columnRole", { column: columnName(t, format, columns[i]!) })}
              value={role}
              options={COLUMN_ROLES.map((r) => ({
                value: r,
                label: t(`importRules.role.${r}` as MessageKey),
              }))}
              onChange={(r) => setValue(roles.map((x, j) => (i === j ? r : x)))}
            />
          ))}
        </div>
      );
      break;
    }
  }
  // A field that was «not told apart» has no column yet: it is asked here.
  // A rule of two columns takes them from the sum: there is nothing to ask.
  const twoColumns = name === "direction" && (value as Direction | null)?.rule === "columns";
  const askColumn = ON_COLUMNS.includes(name) && field.columns.length === 0 && !twoColumns;
  if (askColumn) need = 1;
  const chosen = columns.filter((c) => c > 0).length;
  // One column told twice is refused by the server: it is not sent.
  const twice = name === "amount" && need === 2 && columns[0] !== undefined && columns[0] === columns[1];
  const ready =
    (name === "primaryDate" || (value !== null && value !== undefined)) && chosen >= need && !twice;

  return (
    <div className="acm-wide">
      {control}
      {askColumn ? columnSelect(0, word("column.any")) : null}
      <div className="acm-actions">
        <Button
          label={t("accountMemory.done")}
          disabled={!ready}
          disabledReason={twice ? t("accountMemory.column.same") : undefined}
          onClick={() =>
            onDone({
              value: name === "primaryDate" ? null : value,
              columns: columns.slice(0, FIXED.includes(name) ? need : columns.length),
            })
          }
        />
        <Button label={t("accountMemory.askEveryTime")} onClick={() => onDone({ ask: true })} />
        <Button label={t("accountMemory.keep")} variant="quiet" onClick={onClose} />
      </div>
    </div>
  );
}
