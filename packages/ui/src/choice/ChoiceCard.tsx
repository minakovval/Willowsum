import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";

/** `aria-*` and `data-*` attributes go to the element unchanged. */
type PassThrough = { [K in `aria-${string}` | `data-${string}`]?: string | boolean | undefined };

type Ctx = {
  mode: "select" | "action";
  value: string | null;
  stop: string | null;
  clearable: boolean;
  onChange: (value: string | null) => void;
};
const GroupContext = createContext<Ctx | null>(null);

export type ChoiceGroupProps = {
  /** `select`: one option of several is chosen (radiogroup). `action`: cards that do something (group of buttons). */
  mode: "select" | "action";
  /** The accessible name of the group; the place of use gives it (the component holds no strings). */
  label: string;
  /** The chosen card's `value` (`select` only); `null` or absent: nothing chosen. */
  value?: string | null | undefined;
  /** A choice was made (`select`): arrows and Space; a click on the chosen card gives `null` if `clearable`. */
  onChange?: ((value: string | null) => void) | undefined;
  /** A click on the chosen card clears the choice (the import rules grid). */
  clearable?: boolean | undefined;
  className?: string | undefined;
  children: ReactNode;
};

const radios = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLElement>('[role="radio"][data-choice-value]'));
const enabled = (els: HTMLElement[]) => els.filter((e) => e.getAttribute("aria-disabled") !== "true");

/**
 * CMP-78@ui-base ChoiceGroup. `select`: `role="radiogroup"`, roving tabindex (one tab stop: the chosen card, else
 * the first), arrows move focus and choice in a circle, Space chooses, Enter does nothing. `action`: `role="group"`
 * of `<button>`s, Tab walks the cards, Enter and Space call `onChoose`. The wrapper takes no room (`display: contents`),
 * so a table or a list inside keeps its own layout and semantics.
 */
export function ChoiceGroup({
  mode,
  label,
  value = null,
  onChange,
  clearable = false,
  className,
  children,
}: ChoiceGroupProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState<string | null>(null);
  // The tab stop is the chosen card when it is shown, otherwise the first enabled one (read after every render).
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the children (the cards shown) change without a prop of ours
  useLayoutEffect(() => {
    if (mode !== "select" || !ref.current) return;
    const all = enabled(radios(ref.current));
    const values = all.map((e) => e.dataset.choiceValue ?? "");
    const next = value !== null && values.includes(value) ? value : (values[0] ?? null);
    setStop((s) => (s === next ? s : next));
  });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (mode !== "select") return;
    const target = (e.target as HTMLElement).closest<HTMLElement>('[role="radio"]');
    if (!target) return;
    if (e.key === "Enter") {
      e.preventDefault(); // Enter has no action of its own
      return;
    }
    const step =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? 1
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? -1
          : 0;
    if (step === 0 || !ref.current) return;
    e.preventDefault();
    const all = enabled(radios(ref.current));
    const at = all.indexOf(target);
    const next = all[(at + step + all.length) % all.length];
    if (!next) return;
    next.focus();
    onChange?.(next.dataset.choiceValue ?? null);
  };
  return (
    <GroupContext.Provider value={{ mode, value, stop, clearable, onChange: (v) => onChange?.(v) }}>
      <div
        ref={ref}
        role={mode === "select" ? "radiogroup" : "group"}
        aria-label={label}
        className={["ws-choice-group", className].filter(Boolean).join(" ")}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </GroupContext.Provider>
  );
}

export type ChoiceCardProps = PassThrough & {
  /** `card`: a tile with a frame (goal templates). `number`: a compact frameless number (a row of the original). */
  kind?: "card" | "number" | undefined;
  /** The id of the option in the group (`select`). */
  value?: string | undefined;
  /** Not available: skipped by arrows, `aria-disabled`, out of the tab order. */
  disabled?: boolean | undefined;
  /** `action` mode: called by a click, Enter or Space. */
  onChoose?: (() => void) | undefined;
  /** Fixes a state for the gallery; real hover and Tab give the same look. */
  "data-state"?: "hover" | "focus" | undefined;
  className?: string | undefined;
  children?: ReactNode;
};

/** CMP-78@ui-base ChoiceCard: one option of a `ChoiceGroup`. */
export function ChoiceCard({
  kind = "card",
  value,
  disabled = false,
  onChoose,
  className,
  children,
  ...rest
}: ChoiceCardProps) {
  const ctx = useContext(GroupContext);
  const classes = ["ws-choice-card", kind === "number" && "ws-choice-card-number", className]
    .filter(Boolean)
    .join(" ");
  if (!ctx || ctx.mode === "action") {
    return (
      <button type="button" className={classes} disabled={disabled} onClick={() => onChoose?.()} {...rest}>
        {children}
      </button>
    );
  }
  const v = value ?? "";
  const checked = ctx.value === v;
  return (
    <button
      type="button"
      role="radio"
      className={classes}
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      data-choice-value={v}
      data-checked={checked || undefined}
      tabIndex={!disabled && ctx.stop === v ? 0 : -1}
      onClick={() => {
        if (disabled) return;
        ctx.onChange(checked && ctx.clearable ? null : v);
      }}
      {...rest}
    >
      {children}
    </button>
  );
}
