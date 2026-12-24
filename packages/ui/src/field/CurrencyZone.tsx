import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { currencySymbolOf, translate, useI18n, type MessageKey } from "@willowsum/i18n";
import { Icon } from "../icons/Icon.tsx";
import { nextActive, optionId, OptionRow, useActiveInView } from "../select/listbox.tsx";
import { usePanelLayer } from "../select/usePanelLayer.ts";

/** CMP-02@ds FR 3: the currency of an amount field can be changed in the field. */
export interface CurrencyChoice {
  /** The recently chosen currencies (ISO 4217), the group «Останні» at the top of the list. */
  recent: readonly string[];
  /** A currency was chosen; the number in the field stays as typed and is checked against the new currency. */
  onChange: (code: string) => void;
  /** «Усі валюти…»: the form opens the full list with search (the «з пошуком» variant of the list). */
  onAll: () => void;
}

/** The field box of the currency list: the panel hangs from an empty anchor after it. */
const fieldBox = (panel: HTMLElement) => panel.parentElement?.previousElementSibling ?? null;

/** «євро», «гривня»: the name of a currency in the language, or its code when the messages have none. */
function currencyName(locale: Parameters<typeof translate>[0], code: string): string {
  const key = `amount.spoken.currency.${code}.one`;
  const name = translate(locale, key as MessageKey);
  return name === key ? code : name;
}

/** Whether the language writes the currency symbol before the number («€1,240.00» in English, «1 240,00 €» in Ukrainian). */
function symbolFirst(locale: string, currency: string): boolean {
  const parts = new Intl.NumberFormat(locale, { style: "currency", currency }).formatToParts(1);
  return parts.findIndex((p) => p.type === "currency") < parts.findIndex((p) => p.type === "integer");
}

/**
 * CMP-02@ds FR 3, AC 16: the zone «€ ˅» of an amount field whose currency can be changed — a button on the full height
 * of the field on the side of the symbol, apart from the number by a 1 px `line` (`components.css`), with
 * `aria-haspopup="listbox"`, `aria-expanded` and the name «Валюта: євро». It opens a menu panel under the field: the
 * group «Останні» («€ · EUR · євро», a check by the current one), then «Усі валюти…». ↑ ↓ Home End move, Enter or
 * Space chooses, Esc closes and gives the focus back to the zone. `zone` goes inside the field box, `panel` after it
 * (the box clips what overflows it).
 */
export function useCurrencyZone({
  currency,
  choice,
  disabled,
}: {
  currency: string;
  choice: CurrencyChoice | undefined;
  disabled?: boolean | undefined;
}): { zone: ReactNode; panel: ReactNode; start: boolean } {
  const { t, locale } = useI18n();
  const listId = `ws-currency${useId()}`;
  const root = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  }, []);
  // A press outside the zone and its panel closes the panel (they are apart: the field box clips its content).
  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event) => {
      const inside = [root.current, list.current].some(
        (el) => el && e.target instanceof Node && el.contains(e.target),
      );
      if (!inside) close(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, close]);
  // The list sits at the side of the zone: at the start of the field where the language writes the symbol first.
  usePanelLayer(open, list, { fit: symbolFirst(locale, currency) ? "start" : "end", anchor: fieldBox });
  useActiveInView(listId, open ? active : -1);
  useEffect(() => {
    if (open) list.current?.focus({ preventScroll: true });
  }, [open]);

  if (!choice) return { zone: null, panel: null, start: false };
  const recent = choice.recent;
  const all = recent.length;
  const enabled = [...recent.map(() => true), true];
  const symbol = currencySymbolOf(locale, currency);
  const current = recent.indexOf(currency);
  const start = symbolFirst(locale, currency);

  const choose = (index: number) => {
    close(true);
    if (index === all) choice.onAll();
    else if (recent[index] !== currency) choice.onChange(recent[index]!);
  };
  const show = () => {
    setActive(current >= 0 ? current : 0);
    setOpen(true);
  };
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(true);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (active >= 0) choose(active);
    } else if (e.key === "Tab") close(false);
    else {
      const next = nextActive(e.key, active, enabled, true);
      if (next !== null) {
        e.preventDefault();
        setActive(next);
      }
    }
  };

  const zone = (
    <span ref={root} className="ws-currency-zone-wrap" data-start={start || undefined}>
      <button
        ref={button}
        type="button"
        className="ws-currency-zone"
        data-start={start || undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={t("field.currency.zone", { name: currencyName(locale, currency) })}
        disabled={disabled}
        onClick={() => (open ? close(true) : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            e.preventDefault();
            show();
          }
        }}
      >
        <span aria-hidden="true">{symbol}</span>
        <Icon name={open ? "chevron-up" : "chevron-down"} size={16} tone="muted" />
      </button>
    </span>
  );

  const row = (index: number, label: string, selected: boolean) => (
    <OptionRow
      key={index}
      id={optionId(listId, index)}
      label={label}
      selected={selected}
      active={index === active}
      onChoose={() => choose(index)}
      onHover={() => setActive(index)}
    />
  );
  const panel = open ? (
    <div className="ws-currency-anchor">
      <div
        ref={list}
        id={listId}
        role="listbox"
        tabIndex={-1}
        aria-label={t("field.currency.list")}
        aria-activedescendant={active >= 0 ? optionId(listId, active) : undefined}
        className="ws-dropdown-panel ws-select-list ws-currency-list"
        onKeyDown={onListKey}
      >
        <div role="group" aria-labelledby={`${listId}-recent`} className="ws-select-group">
          <div id={`${listId}-recent`} role="presentation" className="ws-select-group-title">
            {t("field.currency.recent")}
          </div>
          {recent.map((code, i) =>
            row(
              i,
              t("field.currency.option", {
                symbol: currencySymbolOf(locale, code),
                code,
                name: currencyName(locale, code),
              }),
              code === currency,
            ),
          )}
        </div>
        <div role="group" className="ws-currency-all">
          {row(all, t("field.currency.all"), false)}
        </div>
      </div>
    </div>
  ) : null;

  return { zone, panel, start };
}
