import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { IconButton } from "../icons/IconButton.tsx";
import { Icon } from "../icons/Icon.tsx";
import { Popover } from "../popover/Popover.tsx";
import { Segmented } from "../segmented/Segmented.tsx";

/** One type of period of the main mode («Місяць», «Квартал», …) with its periods. */
export interface PeriodTypeChoice {
  id: string;
  label: string;
  /** How its periods are laid out: 12 months of a year, 4 quarters of a year, or a grid of years. */
  layout: "month" | "quarter" | "year";
  /** The ids of the periods that can be chosen, newest first: `2026-10`, `2026-Q4`, `2026`. */
  periods: readonly string[];
  /** The period of this type that holds the chosen one: its year is shown and it is the first to get the focus. */
  anchor: string;
  /** `name` — the full name of a period («Жовтень 2026»); `text` — what its cell shows («Жовтень»). */
  cell: (period: string) => { name: string; text: string };
  /**
   * A type with one period to choose («З початку року»): no grid. A press on the type applies `period` at once; for the
   * keyboard `range` (its dates) is shown under the types, and Enter or Space applies it.
   */
  now?: { period: string; range: string };
}

export interface PeriodCalendarProps {
  types: readonly PeriodTypeChoice[];
  type: string;
  period: string;
  periodLabel: string;
  /** The accessible name of the popover's choice of the type («Тип періоду»). */
  typeLabel: string;
  /** The accessible name of the popover and of its list of periods («Період»). */
  listLabel: string;
  prevYearLabel: string;
  nextYearLabel: string;
  onChoose: (period: string, type: string) => void;
}

const yearOf = (period: string): number => Number(period.slice(0, 4));
const cellsOf = (t: PeriodTypeChoice, year: number): string[] =>
  t.layout === "month"
    ? Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`)
    : t.layout === "quarter"
      ? [1, 2, 3, 4].map((n) => `${year}-Q${n}`)
      : [...t.periods];
const COLUMNS = { month: 3, quarter: 2, year: 3 } as const;

/**
 * CMP-72@PoC, main mode: the field «<період> ˅» and its popover — the choice of the type above the periods of that
 * type. A change of the type keeps the popover open; only a period changes the page.
 */
export function PeriodCalendar({
  types,
  type,
  period,
  periodLabel,
  typeLabel,
  listLabel,
  prevYearLabel,
  nextYearLabel,
  onChoose,
}: PeriodCalendarProps) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState({ type, year: yearOf(period) });
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const shown = types.find((x) => x.id === view.type) ?? types[0]!;
  const enabled = new Set(shown.periods);
  const cells = cellsOf(shown, view.year);
  const marked = shown.id === type ? period : null;
  const tabbable = [marked, shown.anchor, ...cells].find(
    (x) => x !== null && cells.includes(x) && enabled.has(x),
  );
  const years = shown.periods.map(yearOf);
  const first = Math.min(view.year, ...years);
  const last = Math.max(view.year, ...years);

  const show = (id: string) => {
    const to = types.find((x) => x.id === id)!;
    setView({ type: id, year: yearOf(to.anchor) });
  };
  const toggle = () => {
    if (!open) show(type);
    setOpen(!open);
  };

  // The Popover puts the focus on its first control; the chosen period takes it from there.
  useEffect(() => {
    if (open)
      root.current
        ?.querySelector<HTMLElement>('.ws-period-now, [role="option"][tabindex="0"]')
        ?.focus({ preventScroll: true });
  }, [open]);

  // A field near the right edge: the popover moves left so it stays in the window.
  useLayoutEffect(() => {
    const el = root.current?.querySelector<HTMLElement>('[role="dialog"]');
    if (!open || !el) return;
    el.style.marginInlineStart = "";
    const box = el.getBoundingClientRect();
    const gap = Number(getComputedStyle(el).paddingInlineStart.replace("px", "")) || 0;
    const over = Math.min(box.right - (document.documentElement.clientWidth - gap), box.left - gap);
    if (over > 0) el.style.marginInlineStart = `${-over}px`;
  }, [open]);

  const apply = (id: string) => {
    const to = types.find((x) => x.id === id);
    if (!to?.now) return false;
    onChoose(to.now.period, id);
    setOpen(false);
    return true;
  };
  const typeOf = (target: EventTarget) =>
    (target as HTMLElement).closest(".ws-segmented-option")?.querySelector("input")?.value;

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const step = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -COLUMNS[shown.layout],
      ArrowDown: COLUMNS[shown.layout],
      Home: 1,
      End: -1,
    }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    let i = e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : at + step;
    while (items[i]?.getAttribute("aria-disabled") === "true") i += step;
    items[i]?.focus();
  };

  return (
    <div ref={root} className="ws-period-control ws-period-name">
      <button
        ref={opener}
        type="button"
        className="ws-period-button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={periodLabel}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            toggle();
          }
        }}
      >
        <Icon name="calendar" size={16} />
        <span>{periodLabel}</span>
        <Icon name="chevron-down" size={16} />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} label={listLabel} anchor={opener} align="start">
        <div className="ws-period-calendar">
          {/* A pointer press has a `detail`; the click an arrow key makes on a radio has none and applies nothing. */}
          <div
            onClick={(e) => {
              const id = typeOf(e.target);
              if (e.detail > 0 && id) apply(id);
            }}
            onKeyDown={(e) => {
              const id = typeOf(e.target);
              if ((e.key === "Enter" || e.key === " ") && id && apply(id)) e.preventDefault();
            }}
          >
            <Segmented
              legend={typeLabel}
              radiogroup
              value={shown.id}
              options={types.map((x) => ({ value: x.id, label: x.label }))}
              onChange={show}
            />
          </div>
          {shown.layout === "year" || shown.now ? null : (
            <div className="ws-period-year">
              <IconButton
                icon="chevron-left"
                label={prevYearLabel}
                aria-disabled={view.year <= first || undefined}
                onClick={() => view.year > first && setView({ ...view, year: view.year - 1 })}
              />
              <span aria-live="polite">{view.year}</span>
              <IconButton
                icon="chevron-right"
                label={nextYearLabel}
                aria-disabled={view.year >= last || undefined}
                onClick={() => view.year < last && setView({ ...view, year: view.year + 1 })}
              />
            </div>
          )}
          {shown.now ? (
            <button type="button" className="ws-period-cell ws-period-now" onClick={() => apply(shown.id)}>
              {shown.now.range}
            </button>
          ) : (
            <div
              role="listbox"
              aria-label={listLabel}
              className="ws-period-grid"
              data-layout={shown.layout}
              onKeyDown={onKey}
            >
              {cells.map((id) => {
                const { name, text } = shown.cell(id);
                const off = !enabled.has(id);
                return (
                  <button
                    key={id}
                    type="button"
                    role="option"
                    className="ws-period-cell"
                    aria-label={name}
                    aria-selected={id === marked}
                    aria-disabled={off || undefined}
                    tabIndex={id === tabbable ? 0 : -1}
                    onClick={() => {
                      if (off) return;
                      onChoose(id, shown.id);
                      setOpen(false);
                    }}
                  >
                    <span aria-hidden="true" className="ws-period-mark">
                      {id === marked ? "✓" : ""}
                    </span>
                    {text}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </Popover>
    </div>
  );
}
