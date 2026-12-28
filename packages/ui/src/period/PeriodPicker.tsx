import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { IconButton } from "../icons/IconButton.tsx";
import { Icon } from "../icons/Icon.tsx";
import { PeriodCalendar, type PeriodTypeChoice } from "./PeriodCalendar.tsx";

export interface PeriodChoice {
  id: string;
  label: string;
}

interface PeriodPickerBase {
  /** «Тип періоду» (the choice of the type inside the popover); «Бюджетний період» (the group) in the budget mode. */
  typeLabel: string;
  period: string;
  /** The name of the chosen period («Жовтень 2026»). */
  periodLabel: string;
  /** The accessible name of the period list (and, in the main mode, of the group and the popover). */
  periodListLabel: string;
  prevLabel: string;
  nextLabel: string;
  /** «‹» is off when there is no earlier period with data; `prevHint` says why («Даних раніше немає»). */
  prevDisabled?: boolean;
  prevHint?: string;
  nextDisabled?: boolean;
  onPrev: () => void;
  onNext: () => void;
  /** The polite announcement after a change («Показано: Жовтень 2026»). */
  announce: (periodLabel: string) => string;
}

/** The main mode: one field; the popover holds the type of the period and the periods of that type. */
export interface PeriodPickerMainProps extends PeriodPickerBase {
  mode?: "main";
  /** The types the page allows, in order; a type the page does not allow is not passed (CMP-72 AC4). */
  types: readonly PeriodTypeChoice[];
  type: string;
  /** A period was chosen in the popover, with the type it belongs to. */
  onPeriodChange: (period: string, type: string) => void;
  prevYearLabel: string;
  nextYearLabel: string;
}

/** The budget mode of «Бюджет»: only «‹ <період> ›», no type of period. */
export interface PeriodPickerBudgetProps extends PeriodPickerBase {
  mode: "budget";
  /** The budget periods, newest first, for the list that the name opens. */
  periods: readonly PeriodChoice[];
  onPeriodChange: (period: string) => void;
}

export type PeriodPickerProps = PeriodPickerMainProps | PeriodPickerBudgetProps;

/**
 * CMP-72@PoC: «‹ [calendar, name, chevron] ›» — arrows 36 px without a border and between them the field 36 px high
 * (1 px `border-control`); the hit area of each of the three is 44 px. In the main mode the field opens a popover with the
 * type of the period and the periods of that type (`PeriodCalendar`); in the budget mode (`mode="budget"`, «Бюджет») it
 * opens a plain list of periods. Esc closes and gives the focus back to the field. A change is announced politely.
 */
export function PeriodPicker(props: PeriodPickerProps) {
  const [announcement, setAnnouncement] = useState("");
  const touched = useRef(false);
  const { periodLabel, announce } = props;
  useEffect(() => {
    if (touched.current) setAnnouncement(announce(periodLabel));
  }, [periodLabel, announce]);
  const user =
    <A extends unknown[]>(fn: (...a: A) => void) =>
    (...a: A) => {
      touched.current = true;
      fn(...a);
    };
  const main = props.mode === "budget" ? null : props;
  return (
    <div
      className="ws-period-picker"
      role="group"
      aria-label={main ? props.periodListLabel : props.typeLabel}
    >
      <div className="ws-period-current">
        <IconButton
          icon="chevron-left"
          label={
            props.prevDisabled && props.prevHint ? `${props.prevLabel}. ${props.prevHint}` : props.prevLabel
          }
          aria-disabled={props.prevDisabled || undefined}
          onClick={user(() => (props.prevDisabled ? undefined : props.onPrev()))}
        />
        {props.mode === "budget" ? (
          <ListControl
            className="ws-period-name"
            name={props.periodLabel}
            text={props.periodLabel}
            listLabel={props.periodListLabel}
            choices={props.periods}
            value={props.period}
            onChoose={user(props.onPeriodChange)}
          />
        ) : (
          <PeriodCalendar
            types={props.types}
            type={props.type}
            period={props.period}
            periodLabel={props.periodLabel}
            typeLabel={props.typeLabel}
            listLabel={props.periodListLabel}
            prevYearLabel={props.prevYearLabel}
            nextYearLabel={props.nextYearLabel}
            onChoose={user(props.onPeriodChange)}
          />
        )}
        <IconButton
          icon="chevron-right"
          label={props.nextLabel}
          aria-disabled={props.nextDisabled || undefined}
          onClick={user(() => (props.nextDisabled ? undefined : props.onNext()))}
        />
      </div>
      <p className="ws-visually-hidden" role="status" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}

function ListControl({
  className,
  name,
  text,
  listLabel,
  choices,
  value,
  onChoose,
}: {
  className: string;
  name: string;
  text: string;
  listLabel: string;
  choices: readonly PeriodChoice[];
  value: string;
  onChoose: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    const list = root.current;
    (
      list?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]') ??
      list?.querySelector<HTMLElement>('[role="option"]')
    )?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  const onListKey = (e: KeyboardEvent<HTMLUListElement>) => {
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="option"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault();
      items[e.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (e.key === "Tab") setOpen(false);
  };

  return (
    <div ref={root} className={`ws-period-control ${className}`}>
      <button
        ref={opener}
        type="button"
        className="ws-period-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={name}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <Icon name="calendar" size={16} />
        <span>{text}</span>
        <Icon name="chevron-down" size={16} />
      </button>
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label={listLabel}
          className="ws-period-list"
          onKeyDown={onListKey}
        >
          {choices.map((c) => (
            <li key={c.id} role="presentation">
              <button
                type="button"
                role="option"
                aria-selected={c.id === value}
                className="ws-period-option"
                onClick={() => {
                  onChoose(c.id);
                  close();
                }}
              >
                <span aria-hidden="true" className="ws-period-mark" />
                {c.label}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
