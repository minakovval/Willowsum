import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { formatDate, formatLocaleOf, useI18n } from "@willowsum/i18n";
import { Icon } from "../icons/Icon.tsx";
import {
  DATE_MIN_YEAR,
  findDateInPaste,
  maskDate,
  parseTypedDate,
  readTypedDate,
  toTypedDate,
  type PastedDate,
} from "./dateInput.ts";
import { CalendarChip } from "./CalendarChip.tsx";
import { RefusedDates } from "./refusedDates.ts";
import { pressHitArea, SelectFrame, useOutsidePress, type FieldStateProps } from "../select/listbox.tsx";

/** A quick choice under the calendar that the form sets («Сьогодні», «Учора»). */
export interface DateChip {
  label: string;
  /** `YYYY-MM-DD`. */
  value: string;
}

export interface DateFieldProps extends FieldStateProps {
  /**
   * `YYYY-MM-DD`; `""` — no date yet. In `mode="month"` it is `YYYY-MM` (any day is ignored on the way in).
   */
  value: string;
  onChange: (value: string) => void;
  /** «Сьогодні» of the space (`YYYY-MM-DD`): the date gets the grey «· сьогодні», its day the `focus` frame. */
  today: string;
  /** The last date that can be chosen (`YYYY-MM-DD`); later days are `aria-disabled`. */
  max?: string | undefined;
  chips?: readonly DateChip[] | undefined;
  /** The line under the calendar when there is a limit («Майбутні дати недоступні …»). */
  limitNote?: string | undefined;
  id?: string | undefined;
  /**
   * `"day"` (default): a day, typed «ДД.ММ.РРРР» or chosen in the calendar. `"month"`: only a month, the calendar opens
   * at once with the 12 months of the year and `onChange` gets `YYYY-MM` (П-6 rule 5).
   */
  mode?: "day" | "month" | undefined;
}

const DAY_MS = 86_400_000;
const toUtc = (iso: string): Date => new Date(`${iso}T00:00:00Z`);
const toIso = (d: Date): string => d.toISOString().slice(0, 10);
const addDays = (iso: string, n: number): string => toIso(new Date(toUtc(iso).getTime() + n * DAY_MS));
const monthOf = (iso: string): string => iso.slice(0, 7);
/** A day to anchor the calendar on: `YYYY-MM` becomes its 1st. */
const anchor = (v: string): string => (v.length === 7 ? `${v}-01` : v);
const firstOf = (month: string): string => `${month}-01`;

/** The same day `n` months on, clamped to the length of that month («31 січня» + 1 → «28 лютого»). */
function addMonths(iso: string, n: number): string {
  const d = toUtc(iso);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), last));
  return toIso(target);
}

/** The weeks of a month from Monday: `null` for the cells before the 1st and after the last day. */
function weeksOf(month: string): (string | null)[][] {
  const first = toUtc(firstOf(month));
  const lead = (first.getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  const cells: (string | null)[] = [
    ...Array.from({ length: lead }, () => null),
    ...Array.from({ length: days }, (_, i) => addDays(firstOf(month), i)),
  ];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, w) => cells.slice(w * 7, w * 7 + 7));
}

/** Why a date was not taken, and which one: an incomplete text names none. */
type Refusal = { problem: "incomplete" } | { problem: "impossible" | "early" | "late"; date: string };
/** A refusal and the value the field had then: a value set from outside (a ready period) drops the typed text. */
type Held = Refusal & { at: string };

/**
 * CMP-02@PoC «Тип «дата»» (П-6): the 40 px frame with a calendar icon on the left and a chevron on the right. The value
 * is the date in the locale's format, the grey «· сьогодні» for today; in focus the field takes digits «ДД.ММ.РРРР»
 * (dots are put by the field, an incomplete or refused date never changes the value, after leaving it the message says why). A
 * press, the chevron or Alt+↓ opens the month calendar: a 300 px `role="dialog"` layer over the page or the dialog (fixed,
 * never in a scroll body), «Листопад 2026 ▾» opens the 12 months of the year where «‹ ›» turn the years, the weeks are as
 * many as the month has, the arrows stay still (above the field the top is reckoned for 6 weeks), the form's chips and
 * the limit line under it. The days are a `grid`: arrows move by a day or a week, Home / End to the start or end of the
 * week, PageUp / PageDown by a month, Enter chooses, Esc closes and gives the focus back to the field. `mode="month"`
 * opens the 12 months at once and chooses only a month.
 *
 * CMP-02@ds FR 7, AC 18 (design v2, decision 2026-12-20 «Як на дошці DS12»): the date on the left, the 16 px `ink-muted`
 * calendar on the right (`.ws-date-end`, `aria-hidden`, no hit area of its own: a press on it opens the calendar as a
 * press on the text does) and no chevron. Both drawings are in the markup; `components.css` shows one by the nearest
 * `[data-design]`, so design v1 keeps the icon on the left and the chevron.
 */
export function DateField(props: DateFieldProps) {
  const { value, onChange, today, max, chips, limitNote, id, disabled } = props;
  const monthMode = props.mode === "month";
  const { t, locale } = useI18n();
  const auto = useId();
  const base = id ?? `ws-date${auto}`;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLInputElement & HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"days" | "months">(monthMode ? "months" : "days");
  const [gridFocus, setGridFocus] = useState(false);
  const [focusDay, setFocusDay] = useState(anchor(value) || today);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  /** Why the typed date was not taken, said after leaving the field; the typed text stays meanwhile (`editing`). */
  const [refused, setRefused] = useState<Held | null>(null);
  const report = useContext(RefusedDates);
  // Told at once, not only after the render: Enter saves a form straight after the key that refused the date.
  const hold = useCallback(
    (next: Held | null) => {
      setRefused(next);
      report?.(base, next !== null);
    },
    [report, base],
  );
  useEffect(() => {
    report?.(base, refused !== null);
    return () => report?.(base, false);
  }, [report, base, refused]);
  if (refused && refused.at !== value) {
    setRefused(null);
    setEditing(false);
  }
  /** What the last paste gave, and the value it left: a later value drops it. */
  const [pasted, setPasted] = useState<{ found: PastedDate; at: string } | null>(null);
  const month = monthOf(focusDay);
  const allowed = useCallback((iso: string) => max === undefined || iso <= max, [max]);
  const allowedMonth = useCallback((m: string) => max === undefined || m <= max.slice(0, 7), [max]);

  const finishEdit = useCallback(() => {
    if (!editing) return;
    if (draft.replace(/\D/g, "") === "") {
      setEditing(false);
      hold(null);
      if (!props.required && value !== "") onChange("");
      return;
    }
    const read = readTypedDate(draft);
    // A refused date stays in the field as typed (UX guide 6.6); the value does not change.
    if ("problem" in read) hold({ ...read, at: value });
    else if (!allowed(read.iso)) hold({ problem: "late", date: toTypedDate(read.iso), at: value });
    else {
      setEditing(false);
      hold(null);
      if (read.iso !== value) onChange(read.iso);
    }
  }, [editing, draft, props.required, value, onChange, allowed, hold]);
  /** Back to the date the field has: Escape drops the typed text. */
  const revert = () => {
    setEditing(false);
    setPasted(null);
    hold(null);
  };

  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    setGridFocus(false);
    if (refocus) trigger.current?.focus();
  }, []);
  const closeOutside = useCallback(() => {
    close(false);
    finishEdit();
  }, [close, finishEdit]);
  useOutsidePress(open, root, closeOutside);

  // The layer is `position: fixed`: it leaves the scroll body of a dialog. Under the field, or above it when there is no
  // room below; the side and the 6-week height are fixed on opening, so the arrows never move.
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const side = useRef<{ above: boolean; full: number } | null>(null);
  const measure = useCallback(() => {
    const box = root.current;
    const el = panel.current;
    if (!box || !el) return;
    const r = box.getBoundingClientRect();
    const gap = Number(getComputedStyle(el).marginTop.replace(/px$/, "")) || 0;
    if (!side.current) {
      const row = el.querySelector<HTMLElement>(".ws-calendar-day")?.offsetHeight ?? 0;
      const weeks = view === "days" ? weeksOf(month).length : 6;
      const full = el.offsetHeight + (6 - weeks) * row;
      const vh = window.innerHeight;
      side.current = { full, above: r.bottom + 2 * gap + full > vh && r.top - 2 * gap - full >= 0 };
    }
    const { above, full } = side.current;
    const left = Math.max(0, Math.min(r.left, window.innerWidth - el.offsetWidth));
    setPlace({ left, top: above ? r.top - 2 * gap - full : r.bottom });
  }, [view, month]);
  useLayoutEffect(() => {
    if (!open) {
      side.current = null;
      return;
    }
    measure();
  }, [open, measure]);
  useEffect(() => {
    if (!open) return;
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, measure]);

  // The focus follows the active day (or month) of the grid after the keyboard or a move; a press leaves it in the field.
  // Only once the layer is placed: until then it is `visibility: hidden` and a browser refuses the focus (#2322).
  const placed = place !== null;
  useEffect(() => {
    if (!open || !placed || !gridFocus) return;
    const sel = view === "months" ? `[data-month="${month}"]` : `[data-day="${focusDay}"]`;
    grid.current?.querySelector<HTMLElement>(sel)?.focus();
  }, [open, placed, gridFocus, view, focusDay, month]);

  const fmt = formatLocaleOf(locale);
  const cap = useCallback((x: string) => x.charAt(0).toLocaleUpperCase(locale) + x.slice(1), [locale]);
  const monthYear = useCallback(
    (m: string) =>
      cap(
        new Intl.DateTimeFormat(fmt, { month: "long", year: "numeric", timeZone: "UTC" })
          .formatToParts(toUtc(firstOf(m)))
          .filter((p) => p.type === "month" || p.type === "year" || p.type === "literal")
          .map((p) => p.value)
          .join("")
          .replace(/\s+\S*\.$/, "")
          .trim(),
      ),
    [fmt, cap],
  );
  const title = useMemo(() => monthYear(month), [monthYear, month]);
  const year = month.slice(0, 4);
  const weekdays = useMemo(() => {
    const short = new Intl.DateTimeFormat(fmt, { weekday: "short", timeZone: "UTC" });
    // 2024-01-01 was a Monday.
    return Array.from({ length: 7 }, (_, i) => cap(short.format(toUtc(addDays("2024-01-01", i)))));
  }, [fmt, cap]);
  const shortMonths = useMemo(() => {
    const f = new Intl.DateTimeFormat(fmt, { month: "short", timeZone: "UTC" });
    return Array.from({ length: 12 }, (_, i) => f.format(new Date(Date.UTC(2024, i, 1))));
  }, [fmt]);
  const long = useMemo(
    () => new Intl.DateTimeFormat(fmt, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }),
    [fmt],
  );

  const choose = (iso: string) => {
    if (!allowed(iso)) return;
    hold(null);
    setPasted(null);
    setEditing(false);
    setDraft(toTypedDate(iso));
    onChange(iso);
    close(true);
  };

  const chooseMonth = (m: string) => {
    if (!allowedMonth(m)) return;
    if (monthMode) {
      onChange(m);
      close(true);
      return;
    }
    setFocusDay(
      addMonths(
        focusDay,
        (Number(m.slice(0, 4)) - Number(year)) * 12 + Number(m.slice(5)) - Number(month.slice(5)),
      ),
    );
    setView("days");
    setGridFocus(true);
  };

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const moves: Record<string, () => string> =
      view === "months"
        ? {
            ArrowLeft: () => addMonths(focusDay, -1),
            ArrowRight: () => addMonths(focusDay, 1),
            ArrowUp: () => addMonths(focusDay, -4),
            ArrowDown: () => addMonths(focusDay, 4),
            PageUp: () => addMonths(focusDay, -12),
            PageDown: () => addMonths(focusDay, 12),
          }
        : {
            ArrowLeft: () => addDays(focusDay, -1),
            ArrowRight: () => addDays(focusDay, 1),
            ArrowUp: () => addDays(focusDay, -7),
            ArrowDown: () => addDays(focusDay, 7),
            PageUp: () => addMonths(focusDay, -1),
            PageDown: () => addMonths(focusDay, 1),
            // The start and the end of the week (from Monday).
            Home: () => addDays(focusDay, -((toUtc(focusDay).getUTCDay() + 6) % 7)),
            End: () => addDays(focusDay, 6 - ((toUtc(focusDay).getUTCDay() + 6) % 7)),
          };
    const move = moves[e.key];
    if (move) {
      e.preventDefault();
      setFocusDay(move());
    }
  };

  // An optional date once chosen can go back to «Без дати».
  const clearable = !monthMode && !props.required && value !== "";
  const clear = () => {
    hold(null);
    setEditing(false);
    onChange("");
    close(true);
  };

  const openCalendar = (intoGrid: boolean) => {
    setFocusDay(anchor(value) || today);
    setView(monthMode ? "months" : "days");
    setGridFocus(intoGrid);
    setPlace(null);
    setOpen(true);
  };

  const typeInto = (raw: string, growing: boolean) => {
    const text = maskDate(raw, growing);
    setEditing(true);
    setGridFocus(false);
    setDraft(text);
    hold(null);
    setPasted(null);
    const iso = parseTypedDate(text);
    if (iso && allowed(iso)) {
      onChange(iso);
      setFocusDay(iso);
    }
  };
  const startEdit = (text: string) => typeInto(text, false);
  const onType = (e: ChangeEvent<HTMLInputElement>) =>
    typeInto(e.target.value, e.target.value.length > draft.length);

  // CMP-02@ds FR 16: from a pasted text only the one date is taken; otherwise the value stays.
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    const found = findDateInPaste(e.clipboardData.getData("text"));
    if (!found) return;
    e.preventDefault();
    setEditing(false);
    hold(null);
    const bad =
      found.kind === "impossible" || found.kind === "early"
        ? { problem: found.kind, date: found.date }
        : found.kind === "taken" && !allowed(found.iso)
          ? { problem: "late" as const, date: toTypedDate(found.iso) }
          : null;
    if (bad) {
      setEditing(true);
      setDraft(bad.date);
      setPasted(null);
      hold({ ...bad, at: value });
      return;
    }
    const take = found.kind === "taken";
    setPasted({ found, at: take ? found.iso : value });
    if (take && found.iso !== value) {
      onChange(found.iso);
      setFocusDay(found.iso);
    }
  };
  const said = pasted && pasted.at === value ? pasted.found : null;
  const example = toTypedDate(today);
  // UX guide 19.2: a date in a message reads as dates read everywhere («5 лют. 2027 р.»). A day its month does not
  // have is written the same way; a month that does not exist has no name, so the typed text stands.
  const dateWords = (typed: string): string => {
    const [day, mon, yr] = typed.split(".").map(Number) as [number, number, number];
    if (mon < 1 || mon > 12) return typed;
    const at = new Date(0);
    at.setUTCFullYear(yr, mon - 1, 1);
    return new Intl.DateTimeFormat(fmt, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
      .formatToParts(at)
      .map((p) => (p.type === "day" ? String(day) : p.value))
      .join("");
  };
  // UX guide 19.4: the refusal names the date and what is wrong with it.
  const refusalText = (found: Refusal): string => {
    if (found.problem === "incomplete") return t("date.incomplete");
    const date = dateWords(found.date);
    if (found.problem === "impossible") return t("date.impossible", { date, example });
    if (found.problem === "early")
      return t("date.early", { date, min: formatDate(locale, `${DATE_MIN_YEAR}-01-01`) });
    if (max === today) return t("date.future", { date });
    return t("date.late", { date, max: formatDate(locale, max ?? today) });
  };
  const note = said?.kind === "taken" ? t("field.amount.pasted", { value: toTypedDate(said.iso) }) : null;
  const pasteError = said?.kind === "none" ? t("date.paste.none", { example }) : undefined;
  const refusalError = pasteError ?? (refused ? refusalText(refused) : undefined);

  const typing = editing && draft !== "";
  const shown = monthMode
    ? value
      ? monthYear(monthOf(value))
      : ""
    : editing
      ? draft
      : value
        ? formatDate(locale, value)
        : "";
  const empty = props.placeholder ?? t(props.required ? "select.placeholder" : "date.none");
  const fits = !editing;
  // UX guide 19.1: the sample format stands under the field before anything is typed, and while the date is partial.
  const sample =
    !monthMode && !disabled && (editing ? typing && parseTypedDate(draft) === null : value === "");
  const hint =
    sample && !editing && props.hint ? (
      <>
        {props.hint}
        <br />
        {t("date.formatHint")}
      </>
    ) : sample ? (
      t("date.formatHint")
    ) : (
      props.hint
    );
  // Beside a refusal «· сьогодні» would read as an answer about the refused date.
  const showToday = !monthMode && !editing && value !== "" && value === today && !refusalError;
  const frameProps: Omit<DateFieldProps, "value" | "onChange" | "today" | "hint"> & { hint?: ReactNode } = {
    ...props,
    error: pasteError ?? props.error ?? refusalError,
    hint: note ?? hint,
  };

  // Design v2: the calendar on the right, decorative (CMP-02@ds FR 7); hidden in design v1.
  const endIcon = (
    <span className="ws-date-end" aria-hidden="true">
      <Icon name="calendar" size={16} tone="muted" />
    </span>
  );

  return (
    <SelectFrame base={base} props={frameProps}>
      {({ control, label, describedBy, invalid }) => (
        <div
          className="ws-select-box ws-date"
          ref={root}
          onMouseDown={pressHitArea}
          onBlur={(e) => {
            // Tab (or any focus move) out of the field and its calendar closes the calendar and ends the typing.
            const next = e.relatedTarget;
            if (next instanceof Node && e.currentTarget.contains(next)) return;
            if (open && next instanceof Node) close(false);
            finishEdit();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // Escape also gives the field its date back when the typed text is not one it takes.
            const typed = editing ? parseTypedDate(draft) : null;
            const drop = editing && !(typed && allowed(typed));
            if (!open && !drop) return;
            e.preventDefault();
            e.stopPropagation();
            if (drop) revert();
            if (open) close(true);
          }}
        >
          {monthMode ? (
            <button
              ref={trigger}
              id={control}
              type="button"
              className={["ws-select-control", "ws-select-trigger", !value && "ws-select-control--empty"]
                .filter(Boolean)
                .join(" ")}
              aria-haspopup="dialog"
              aria-expanded={open}
              // `aria-required` is not allowed on a button (axe `aria-allowed-attr`, #2114): «обов'язкове» is in the label,
              // which names the button.
              aria-labelledby={`${label} ${control}-value`}
              aria-invalid={invalid || undefined}
              aria-describedby={describedBy}
              disabled={disabled}
              // Enter and Space give a click with no press count (`detail` 0): only they take the focus into the grid.
              onClick={(e) => (open ? close(true) : openCalendar(e.detail === 0))}
              onKeyDown={(e) => {
                if (!open && e.altKey && e.key === "ArrowDown") {
                  e.preventDefault();
                  openCalendar(true);
                }
              }}
            >
              <Icon name="calendar" size={16} tone="muted" />
              <span id={`${control}-value`} className="ws-select-value">
                {shown || empty}
              </span>
              <span className="ws-select-chevron">
                <Icon name={open ? "chevron-up" : "chevron-down"} size={16} tone="muted" />
              </span>
              {endIcon}
            </button>
          ) : (
            <div
              className="ws-select-control ws-date-frame"
              data-invalid={invalid || undefined}
              data-disabled={disabled || undefined}
              onMouseDown={(e) => {
                // CMP-02@ds AC 18: the calendar on the right is no button; a press on it opens the calendar as a press
                // on the text does, the focus goes to the field.
                if (disabled || !(e.target instanceof Element) || !e.target.closest(".ws-date-end")) return;
                e.preventDefault();
                trigger.current?.focus();
                if (open) close(true);
                else openCalendar(false);
              }}
            >
              <Icon name="calendar" size={16} tone="muted" />
              <input
                ref={trigger}
                id={control}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                className={["ws-date-input", fits && "ws-date-input--fit"].filter(Boolean).join(" ")}
                style={
                  showToday || !editing
                    ? { inlineSize: `${Math.max(shown.length, empty.length) + 1}ch` }
                    : undefined
                }
                value={shown}
                placeholder={editing ? t("date.format") : empty}
                aria-haspopup="dialog"
                // `aria-expanded` is not allowed on a text field (axe `aria-allowed-attr`, #2114): the open calendar
                // is its own `dialog`, named by the month.
                aria-required={props.required || undefined}
                aria-invalid={invalid || undefined}
                aria-describedby={describedBy}
                disabled={disabled}
                onFocus={(e) => {
                  if (!editing) e.currentTarget.select();
                }}
                onClick={() => {
                  if (!open) openCalendar(false);
                }}
                onChange={onType}
                onPaste={paste}
                onKeyDown={(e) => {
                  // Enter ends the typing, so a form it saves already knows about a refused date.
                  if (e.key === "Enter") finishEdit();
                  // The words of a chosen date turn into digits at the first key: a digit or a delete replaces the
                  // date (as with all of it selected), a caret move edits it.
                  if (!editing && !e.altKey && !e.ctrlKey && !e.metaKey) {
                    const typed = value ? toTypedDate(value) : "";
                    if (/^\d$/.test(e.key)) {
                      e.preventDefault();
                      startEdit(e.key);
                    } else if (e.key === "Backspace" || e.key === "Delete") {
                      e.preventDefault();
                      startEdit("");
                    } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) startEdit(typed);
                  }
                  if (e.key === "ArrowDown" && (e.altKey || open)) {
                    e.preventDefault();
                    if (open) {
                      setGridFocus(true);
                      // Also when the focus came back from the grid and `gridFocus` is already set.
                      grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
                    } else openCalendar(true);
                  }
                }}
              />
              {showToday ? <span className="ws-date-today">{t("date.todaySuffix")}</span> : null}
              {endIcon}
              <button
                type="button"
                className="ws-date-open"
                tabIndex={-1}
                aria-label={t("date.open")}
                disabled={disabled}
                onClick={(e) => (open ? close(true) : openCalendar(e.detail === 0))}
              >
                <Icon name={open ? "chevron-up" : "chevron-down"} size={16} tone="muted" />
              </button>
            </div>
          )}
          {/* What was taken from a paste is said politely; the line itself is the field's hint. */}
          <div className="ws-field-live" aria-live="polite">
            {note && <span className="ws-visually-hidden">{note}</span>}
          </div>
          {open ? (
            <div
              ref={panel}
              className="ws-dropdown-panel ws-calendar"
              role="dialog"
              aria-label={t(monthMode ? "date.monthDialog" : "date.dialog")}
              style={
                place
                  ? { insetBlockStart: place.top, insetInlineStart: place.left }
                  : { visibility: "hidden" }
              }
              // A press in the layer keeps the focus where it is (the typed field) until a key moves it into the grid.
              onMouseDown={(e) => e.preventDefault()}
            >
              <div className="ws-calendar-head">
                {view === "days" ? (
                  <button
                    type="button"
                    id={`${base}-month`}
                    className="ws-calendar-title"
                    aria-expanded={false}
                    onClick={() => {
                      setView("months");
                      setGridFocus(true);
                    }}
                  >
                    {title}
                    <Icon name="chevron-down" size={16} tone="muted" />
                  </button>
                ) : (
                  <span id={`${base}-month`} className="ws-calendar-title">
                    {year}
                  </span>
                )}
                <span className="ws-calendar-navs">
                  <button
                    type="button"
                    className="ws-calendar-nav"
                    aria-label={t(view === "days" ? "date.prevMonth" : "date.prevYear")}
                    onClick={() => setFocusDay(addMonths(focusDay, view === "days" ? -1 : -12))}
                  >
                    <Icon name="chevron-left" size={16} />
                  </button>
                  <button
                    type="button"
                    className="ws-calendar-nav"
                    aria-label={t(view === "days" ? "date.nextMonth" : "date.nextYear")}
                    onClick={() => setFocusDay(addMonths(focusDay, view === "days" ? 1 : 12))}
                  >
                    <Icon name="chevron-right" size={16} />
                  </button>
                </span>
              </div>
              {view === "months" ? (
                <div
                  ref={grid}
                  role="group"
                  aria-label={t("date.pickMonth")}
                  className="ws-calendar-months"
                  onFocus={() => setGridFocus(true)}
                  onKeyDown={onGridKey}
                >
                  {shortMonths.map((name, i) => {
                    const m = `${year}-${String(i + 1).padStart(2, "0")}`;
                    return (
                      <button
                        key={m}
                        type="button"
                        className="ws-calendar-month"
                        data-month={m}
                        aria-label={monthYear(m)}
                        aria-pressed={m === value.slice(0, 7)}
                        aria-disabled={!allowedMonth(m) || undefined}
                        tabIndex={m === month ? 0 : -1}
                        onClick={() => chooseMonth(m)}
                      >
                        {name}
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div
                  ref={grid}
                  role="grid"
                  aria-labelledby={`${base}-month`}
                  onFocus={() => setGridFocus(true)}
                  onKeyDown={onGridKey}
                >
                  <div role="row" className="ws-calendar-row">
                    {weekdays.map((w) => (
                      <span key={w} role="columnheader" className="ws-calendar-weekday">
                        {w}
                      </span>
                    ))}
                  </div>
                  {weeksOf(month).map((week, w) => (
                    <div role="row" key={w} className="ws-calendar-row">
                      {week.map((day, d) =>
                        day === null ? (
                          <span key={d} role="gridcell" className="ws-calendar-blank" />
                        ) : (
                          <button
                            key={day}
                            type="button"
                            role="gridcell"
                            className="ws-calendar-day"
                            data-day={day}
                            data-today={day === today || undefined}
                            aria-selected={day === value}
                            aria-disabled={!allowed(day) || undefined}
                            aria-label={long.format(toUtc(day))}
                            tabIndex={day === focusDay ? 0 : -1}
                            onClick={() => choose(day)}
                          >
                            {Number(day.slice(8))}
                          </button>
                        ),
                      )}
                    </div>
                  ))}
                </div>
              )}
              {view === "days" && (chips?.length || clearable) ? (
                <div className="ws-calendar-chips">
                  {(chips ?? []).map((c) => (
                    <CalendarChip key={c.value} pressed={c.value === value} onClick={() => choose(c.value)}>
                      {c.label}
                    </CalendarChip>
                  ))}
                  {clearable ? <CalendarChip onClick={() => clear()}>{t("date.none")}</CalendarChip> : null}
                </div>
              ) : null}
              {view === "days" && limitNote ? <p className="ws-calendar-note">{limitNote}</p> : null}
            </div>
          ) : null}
        </div>
      )}
    </SelectFrame>
  );
}
