import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FocusEvent,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { currencySymbolOf, formatNumber, translate, useI18n, type MessageKey } from "@willowsum/i18n";
import { ReasonLock } from "../icons/ReasonLock.tsx";
import { useTooltip } from "../tooltip/Tooltip.tsx";
import { formatCompactNumber } from "../amount/compact.ts";
import { currencyPlaces, displayAmount, editAmount, amountInPlaces, type AmountProblem } from "./amount.ts";
import { findAmountInPaste, oneLine, readAmountText } from "./amountText.ts";
import { FieldError } from "./FieldError.tsx";
import { nameLength, overLimit } from "./graphemes.ts";
import { useCurrencyZone, type CurrencyChoice } from "./CurrencyZone.tsx";

export interface FieldProps {
  /** The visible label above the field; never moved into it or replaced by the placeholder. */
  label: string;
  value: string;
  onChange?: ((value: string) => void) | undefined;
  onBlur?: (() => void) | undefined;
  /** Shown in the empty field, in the same type as the entered text, `ink-muted`. */
  placeholder?: string | undefined;
  /** What to enter («До 999 999 999,99»); also the reason beside a disabled field. Replaced by `error`. */
  hint?: ReactNode;
  /** What to do, without the word «Помилка» (the field adds it): «Введіть суму числом, наприклад 1 200,50.» */
  error?: string | null | undefined;
  /** «*» in `loss` after the label and the word «обов’язкове поле» for screen readers; `aria-required`. */
  required?: boolean | undefined;
  disabled?: boolean | undefined;
  readOnly?: boolean | undefined;
  /** `date`: the browser's own date input (YYYY-MM-DD value), until the design system has a date picker. */
  type?: "text" | "email" | "search" | "tel" | "url" | "date" | undefined;
  inputMode?: InputHTMLAttributes<HTMLInputElement>["inputMode"];
  name?: string | undefined;
  autoComplete?: string | undefined;
  id?: string | undefined;
  /** Inside the field on the left: an icon (the magnifier of a search field). Decorative. */
  prefix?: ReactNode;
  /** Inside the field on the right in `ink-muted`: the unit or currency. Read after the label. */
  suffix?: ReactNode;
  /**
   * The limit of the text. Nothing is ever cut (CMP-02@ds FR 15, DS-05@PoC FR 12): the field keeps the whole text
   * and says it is too long, and the consumer does not send it. With `counter` (names: 40) the characters are counted
   * as the servers count them (code points, DS-03@PoC FR 13), the counter shows the excess and the error says by how
   * much to shorten. Without it the limit is a technical one (the 200 characters the server takes for a search) in
   * UTF-16 units.
   */
  maxLength?: number | undefined;
  /** With `maxLength`: the counter «32 / 40» inside the field on the right. */
  counter?: boolean | undefined;
  /** `search` — the 36 px field above a list; `cell` — the 32 px field inside a table cell (board ScreenBudget № 10, № 12). */
  size?: "default" | "search" | "cell" | undefined;
  /** The label is read, not shown: only for the search field of a list toolbar (CMP-60), whose placeholder says what it searches. */
  labelHidden?: boolean | undefined;
  className?: string | undefined;
}

interface ViewProps extends Omit<FieldProps, "value" | "onChange" | "onBlur"> {
  /** The text in the input. */
  text: string;
  onText?: ((text: string) => void) | undefined;
  onFocus?: (() => void) | undefined;
  onLeave?: (() => void) | undefined;
  /** Not editing: the shorter text shown when `text` does not fit (an amount's «4,51 млрд»). */
  short?: string | null | undefined;
  /** The full value for the tooltip; defaults to `text`. */
  full?: string | undefined;
  /** The amount variant: tabular figures and the decimal keyboard. */
  numeric?: boolean | undefined;
  /**
   * The input's form is being submitted (Enter in the field submits without leaving it): check the value now and
   * say whether it is in error. The first field in error of the form then takes the focus, so a screen reader
   * reads its name with the error.
   */
  onSubmitForm?: (() => boolean) | undefined;
  /** A paste the field handles itself calls `preventDefault`. */
  onPaste?: ((e: ClipboardEvent<HTMLInputElement>) => void) | undefined;
  /** A short line under the field, said politely: what the field took from a pasted text. */
  note?: string | null | undefined;
  /** CMP-02@ds FR 3: the currency zone (a button) inside the box, on the side of the symbol; its panel after the box. */
  zone?: { button: ReactNode; panel: ReactNode; start: boolean } | undefined;
}

/**
 * The width the input may take in its box. An abbreviated amount shrinks the input to its own text
 * (`field-sizing: content`), so its width alone no longer says how much room there is: it is read with the
 * abbreviated style taken off for that one synchronous layout and put back at once.
 */
function roomOf(el: HTMLInputElement): number {
  const abbreviated = el.dataset["abbreviated"];
  if (abbreviated === undefined) return el.clientWidth;
  delete el.dataset["abbreviated"];
  const room = el.clientWidth;
  el.dataset["abbreviated"] = abbreviated;
  return room;
}

/** Submit events on which a field in error already took the focus: only the first one of a form does. */
const focusedOn = new WeakSet<Event>();

const ids = (...list: (string | false | null | undefined)[]) => list.filter(Boolean).join(" ") || undefined;

/**
 * Whether `text` fits the input's width, measured with a hidden copy in the same type. Re-measured when the
 * text or the width changes; while the field is edited it is not measured (the full text is shown then).
 */
function useFits(text: string, enabled: boolean) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const probeRef = useRef<HTMLSpanElement | null>(null);
  const [fit, setFit] = useState<{ text: string; fits: boolean }>({ text, fits: true });

  useLayoutEffect(() => {
    const el = inputRef.current;
    const p = probeRef.current;
    if (!enabled || !el || !p) return;
    const measure = () => {
      p.textContent = text;
      const fits = p.getBoundingClientRect().width <= roomOf(el) + 0.5;
      setFit((prev) => (prev.text === text && prev.fits === fits ? prev : { text, fits }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el.parentElement ?? el);
    return () => ro.disconnect();
  }, [text, enabled]);

  return { inputRef, probeRef, fits: !enabled || fit.text !== text || fit.fits };
}

function FieldView({
  label,
  text,
  onText,
  onFocus,
  onLeave,
  short,
  full,
  numeric,
  onSubmitForm,
  placeholder,
  hint,
  error,
  required,
  disabled,
  readOnly,
  type = "text",
  inputMode,
  name,
  autoComplete,
  id: ownId,
  prefix,
  suffix,
  maxLength,
  counter,
  size = "default",
  labelHidden = false,
  className,
  zone,
  onPaste,
  note,
}: ViewProps) {
  const { t, locale } = useI18n();
  const autoId = useId();
  const id = ownId ?? autoId;
  const [editing, setEditing] = useState(false);
  const { inputRef, probeRef, fits } = useFits(text, !editing && text !== "");
  const abbreviated = !fits && !!short;
  const { triggerProps, tooltip } = useTooltip(full ?? text, !fits);
  const showCounter = counter && maxLength !== undefined;
  const over = showCounter ? overLimit(text, maxLength) : 0;
  const shownError =
    error ||
    (over > 0
      ? t("field.error.over", { field: label, over: formatNumber(locale, String(over)) })
      : maxLength !== undefined && !showCounter && text.length > maxLength
        ? t("field.error.tooLong", {
            field: label,
            count: formatNumber(locale, String(text.length)),
            max: formatNumber(locale, String(maxLength)),
          })
        : null);
  const invalid = !!shownError;
  const state = disabled ? "disabled" : readOnly ? "readonly" : invalid ? "error" : "default";

  const messageId = `${id}-message`;
  const suffixId = `${id}-suffix`;
  const counterId = `${id}-counter`;
  const noteId = `${id}-note`;
  const length = maxLength === undefined ? 0 : nameLength(text);
  const counterText =
    maxLength === undefined
      ? ""
      : t("field.counter", {
          count: formatNumber(locale, String(length)),
          max: formatNumber(locale, String(maxLength)),
        });

  // Listened to on the form itself, so the field has checked its value before the consumer's submit handler runs.
  const submitRef = useRef(onSubmitForm);
  useLayoutEffect(() => {
    submitRef.current = onSubmitForm;
  });
  const checksOnSubmit = !!onSubmitForm;
  useEffect(() => {
    const form = inputRef.current?.form;
    if (!checksOnSubmit || !form) return;
    const onSubmit = (e: Event) => {
      const el = inputRef.current;
      if (!submitRef.current?.() || !el || focusedOn.has(e)) return;
      focusedOn.add(e);
      el.focus();
    };
    form.addEventListener("submit", onSubmit);
    return () => form.removeEventListener("submit", onSubmit);
  }, [checksOnSubmit, inputRef]);

  const setInput = (el: HTMLInputElement | null) => {
    inputRef.current = el;
    triggerProps?.ref(el);
  };
  const focus = (e: FocusEvent<HTMLInputElement>) => {
    setEditing(true);
    triggerProps?.onFocus(e);
    onFocus?.();
  };
  const blur = (e: FocusEvent<HTMLInputElement>) => {
    setEditing(false);
    triggerProps?.onBlur(e);
    onLeave?.();
  };

  return (
    <div
      className={className ? `ws-field ${className}` : "ws-field"}
      data-state={state}
      data-amount={numeric || undefined}
    >
      <label className={labelHidden ? "ws-visually-hidden" : "ws-field-label"} htmlFor={id}>
        {label}
        {required && (
          <>
            <span className="ws-field-required" aria-hidden="true">
              {" *"}
            </span>
            <span className="ws-visually-hidden">{`, ${t("field.required")}`}</span>
          </>
        )}
      </label>
      <div
        className="ws-field-box"
        data-size={size}
        data-zone={zone ? (zone.start ? "start" : "end") : undefined}
        onMouseDown={(e) => {
          // A press on the box outside the input (beside a short amount, on the unit) puts the caret in it.
          if (e.target === inputRef.current || disabled) return;
          if (e.target instanceof Element && e.target.closest(".ws-currency-zone-wrap")) return;
          e.preventDefault();
          inputRef.current?.focus();
        }}
      >
        {zone?.start ? zone.button : null}
        {prefix && (
          <span className="ws-field-prefix" aria-hidden="true">
            {prefix}
          </span>
        )}
        <input
          ref={setInput}
          id={id}
          className="ws-field-input"
          type={type}
          name={name}
          value={abbreviated ? short : text}
          placeholder={placeholder}
          autoComplete={autoComplete}
          inputMode={numeric ? "decimal" : inputMode}
          disabled={disabled}
          readOnly={readOnly}
          data-numeric={numeric || undefined}
          data-abbreviated={abbreviated || undefined}
          aria-required={required || undefined}
          aria-invalid={invalid || undefined}
          aria-describedby={ids(
            (invalid || !!hint) && messageId,
            !!note && noteId,
            !!suffix && suffixId,
            showCounter && counterId,
            triggerProps?.["aria-describedby"],
          )}
          onChange={(e) => {
            // No `maxlength` attribute: it would cut a paste, and the browser counts UTF-16 units.
            onText?.(e.target.value);
          }}
          onPaste={onPaste}
          onFocus={focus}
          onBlur={blur}
          onMouseEnter={triggerProps?.onMouseEnter}
          onMouseLeave={triggerProps?.onMouseLeave}
          onMouseDown={triggerProps?.onMouseDown}
        />
        <span ref={probeRef} className="ws-field-probe" aria-hidden="true" />
        {showCounter && (
          <span className="ws-field-counter" id={counterId}>
            {counterText}
          </span>
        )}
        {suffix && (
          <span className="ws-field-suffix" id={suffixId}>
            {suffix}
          </span>
        )}
        {zone && !zone.start ? zone.button : null}
      </div>
      {zone?.panel}
      {/* Reaching the limit is said once, politely; the counter itself is read with the field (`aria-describedby`). */}
      {showCounter && (
        <span className="ws-field-counter-live ws-visually-hidden" aria-live="polite">
          {maxLength !== undefined && length >= maxLength ? counterText : ""}
        </span>
      )}
      {/* The error is announced at once when it appears; the region exists before it is filled. */}
      <div className="ws-field-live" aria-live="assertive">
        {invalid && <FieldError id={messageId}>{shownError}</FieldError>}
      </div>
      {/* No `role="status"`: a screen's own status line stays the only one. */}
      {note !== undefined && (
        <div className="ws-field-live" aria-live="polite">
          {note && (
            <span className="ws-field-hint" id={noteId}>
              {note}
            </span>
          )}
        </div>
      )}
      {!invalid && hint && (
        <span className="ws-field-hint" id={messageId}>
          {disabled && <ReasonLock />}
          {hint}
        </span>
      )}
      {tooltip}
    </div>
  );
}

/**
 * CMP-02@PoC Field: a one-line field with its label above, the hint below and the error in place of the hint.
 * States: hover and focus (the `ink` border, the 3 px `focus` ring around the whole field), error (`loss` border,
 * «Помилка. …» with a marker, `aria-invalid`), disabled (`disabled-bg`, `disabled-ink`, no border), read-only
 * (`surface-100`), empty (placeholder and hint). The field never grows: a longer text is cut off with an ellipsis
 * and, only then, the full text is in a tooltip (CMP-25). Visible 40 px (search 36 px), touch area 44 px.
 */
export function Field({ value, onChange, onBlur, ...rest }: FieldProps) {
  return <FieldView {...rest} text={value} onText={onChange} onLeave={onBlur} />;
}

export interface AmountFieldProps extends Omit<
  FieldProps,
  "value" | "onChange" | "type" | "inputMode" | "maxLength" | "counter" | "suffix"
> {
  /** The amount as a decimal string («4512300000.00»), or null when empty. */
  value: string | null;
  /**
   * The new amount padded to the currency's digits, or null with the problem the field shows itself
   * («invalid», «places») or with none when the field is empty. Called as the user types (valid text only)
   * and when the field is left.
   */
  onChange?: ((value: string | null, problem: AmountProblem | null) => void) | undefined;
  /** ISO 4217 code: the digits of the amount and the suffix. */
  currency: string;
  /**
   * The digits after the point the amount may have; default: the minor units of the currency registry
   * (`currencyInfo(code).minorUnits` of `domain-kernel`, as the server checks them).
   */
  places?: number | undefined;
  /** Shown on the right in `ink-muted`; default: the currency symbol of the language («€», «₴»). */
  suffix?: ReactNode;
  /**
   * CMP-02@ds FR 3: the currency can be changed in the field — the zone «€ ˅» (on the side where the language puts the
   * symbol) instead of the symbol alone.
   */
  currencyChoice?: CurrencyChoice | undefined;
  /**
   * Text typed before the first render (a restored draft, a gallery case), checked at once: «3 000,005» for euro
   * shows the decimals error without a key press. Read only on the first render.
   */
  initialText?: string | undefined;
}

/**
 * CMP-02@PoC «Вміст», «Довгі значення»: the amount field. Decimal keyboard, tabular figures. Leaving the field
 * pads the amount to the currency's digits («12,3» → «12,30»); more digits than the currency has, or text that is
 * not a number, is an error that says what to do. Not being edited, an amount that does not fit is shown
 * abbreviated with a dotted underline («4,51 млрд») and the full value in the tooltip; a value with more digits
 * than the currency's is shown rounded with «≈». The focus brings back the full value. The value lives in the
 * consumer's state as a decimal string, never as the shown text.
 */
export function AmountField({
  value,
  onChange,
  onBlur,
  currency,
  places: placesProp,
  suffix,
  error,
  initialText,
  currencyChoice,
  ...rest
}: AmountFieldProps) {
  const { t, locale } = useI18n();
  const places = placesProp ?? currencyPlaces(currency);
  const [draft, setDraft] = useState<string | null>(initialText ?? null);
  const [problem, setProblem] = useState<AmountProblem | null>(() =>
    initialText === undefined ? null : readAmountText(initialText, locale, places, currency).problem,
  );
  /** «Взято зі вставленого: …» until the person changes the text. */
  const [taken, setTaken] = useState<string | null>(null);
  // A new currency checks the amount again against its digits (FIN-01 FR 3): «1200,5» stops being valid for JPY,
  // «1,234» refused for EUR becomes valid for KWD, «1200.50» becomes «1200». The value never keeps the old digits.
  // The field's own state is adjusted during render; the consumer hears of it once, after the render.
  const unit = `${currency}:${places}`;
  const [checkedFor, setCheckedFor] = useState(unit);
  const [recheck, setRecheck] = useState<{ value: string | null; problem: AmountProblem | null } | null>(
    null,
  );
  const reported = useRef<typeof recheck>(null);
  /** Whether the field has the focus, and the value it reported last (#392 N3). */
  const [focused, setFocused] = useState(false);
  const [said, setSaid] = useState<string | null | undefined>(undefined);
  if (checkedFor !== unit) {
    setCheckedFor(unit);
    setTaken(null);
    if (draft !== null) {
      const parsed = readAmountText(draft, locale, places, currency);
      if (parsed.problem === null && problem !== null) setDraft(null);
      setProblem(parsed.problem);
      setSaid(parsed.value);
      setRecheck({ value: parsed.value, problem: parsed.problem });
    } else if (value !== null) {
      const fitted = amountInPlaces(value, places);
      if (fitted === null) {
        setDraft(editAmount(locale, value, places));
        setProblem("places");
        setSaid(null);
        setRecheck({ value: null, problem: "places" });
      } else if (fitted !== value) {
        setSaid(fitted);
        setRecheck({ value: fitted, problem: null });
      }
    }
  }
  useEffect(() => {
    if (recheck === null || reported.current === recheck) return;
    reported.current = recheck;
    onChange?.(recheck.value, recheck.problem);
  }, [recheck, onChange]);
  // #392 N3: a value the consumer changes itself (a form reset) while the field is not focused replaces a draft kept
  // for its error; the value the field reported itself (null with «places») keeps the draft and the error.
  const report = (next: string | null, nextProblem: AmountProblem | null) => {
    setSaid(next);
    onChange?.(next, nextProblem);
  };
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (value !== said) setTaken(null);
    if (!focused && value !== said && draft !== null) {
      setDraft(null);
      setProblem(null);
    }
  }
  // The text the focus put in the field: leaving it unchanged keeps the value as it was (even «≈ 0,33»).
  const start = useRef<string | null>(null);

  /**
   * Checks what was typed: on leaving the field (CMP-02 AC2, DS-03@PoC AC3) and when its form is submitted with the
   * focus still in it (DS-03@PoC AC4). Text left unchanged keeps the value as it was.
   */
  const check = (leaving: boolean): boolean => {
    if (draft === null) return !!error;
    if (draft === start.current) {
      if (leaving) setDraft(null);
      return !!(error ?? problem);
    }
    const parsed = readAmountText(draft, locale, places, currency);
    setProblem(parsed.problem);
    if (parsed.problem === null && leaving) setDraft(null);
    report(parsed.value, parsed.problem);
    return !!(error ?? parsed.problem);
  };

  const shown = value === null ? null : displayAmount(locale, value, places);
  const text =
    draft ?? (shown ? (shown.approx ? t("field.amount.approx", { value: shown.text }) : shown.text) : "");
  const short = draft === null && value !== null ? formatCompactNumber({ value, locale }) : null;

  const zone = useCurrencyZone({ currency, choice: currencyChoice, disabled: rest.disabled });
  const nameKey = `amount.spoken.currency.${currency}.other`;
  const named = translate(locale, nameKey as MessageKey);
  const ownError =
    problem === "places"
      ? t("field.amount.error.places", {
          places: formatNumber(locale, String(places)),
          currency: named === nameKey ? currency : named,
        })
      : problem === "invalid"
        ? t("field.amount.error.number", { example: displayAmount(locale, "1200.5", places).text })
        : problem === "currency"
          ? t("field.amount.error.currency", {
              currency,
              example: displayAmount(locale, "1200.5", places).text,
            })
          : null;

  // CMP-02@ds FR 12: from a longer pasted text only the amount is taken; what cannot be told stays as pasted.
  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    if (rest.disabled || rest.readOnly) return;
    const pasted = e.clipboardData.getData("text");
    const found = findAmountInPaste(pasted, locale, places, currency);
    if (!found) return;
    e.preventDefault();
    if (found.kind === "taken") {
      const next = editAmount(locale, found.value, places);
      setDraft(next);
      setProblem(null);
      setTaken(next);
      report(found.value, null);
    } else {
      const next = found.kind === "currency" ? "currency" : "invalid";
      setDraft(oneLine(pasted));
      setProblem(next);
      setTaken(null);
      report(null, next);
    }
  };

  return (
    <FieldView
      {...rest}
      numeric
      text={text}
      short={short}
      suffix={currencyChoice ? undefined : (suffix ?? currencySymbolOf(locale, currency))}
      zone={zone.zone ? { button: zone.zone, panel: zone.panel, start: zone.start } : undefined}
      // A text the field cannot read is said as that, never as an empty required field (CMP-02@ds FR 11).
      error={ownError ?? error}
      onPaste={paste}
      note={taken === null ? null : t("field.amount.pasted", { value: taken })}
      onFocus={() => {
        setFocused(true);
        if (draft !== null) return;
        start.current = value === null ? "" : editAmount(locale, value, places);
        setDraft(start.current);
      }}
      onText={(next) => {
        setDraft(next);
        setTaken(null);
        const parsed = readAmountText(next, locale, places, currency);
        if (parsed.problem === null) {
          setProblem(null);
          report(parsed.value, null);
        }
      }}
      onLeave={() => {
        setFocused(false);
        check(true);
        onBlur?.();
      }}
      onSubmitForm={() => check(false)}
    />
  );
}
