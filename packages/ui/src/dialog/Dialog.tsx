import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useI18n } from "@willowsum/i18n";
import { RefusedDates, useRefusedDates } from "../field/refusedDates.ts";
import { Icon, type IconName } from "../icons/Icon.tsx";
import { IconButton } from "../icons/IconButton.tsx";
import { useTooltip } from "../tooltip/Tooltip.tsx";
import { designNear } from "../theme/useDesign.ts";
import { PortalRootContext } from "./portal.ts";

/** The tone of the icon tile (CMP-21@PoC «Розміри і стиль»): `tint-info`, `tint-warning`, `tint-negative`. */
export type DialogTone = "info" | "warning" | "danger";
/** 560 px for every dialog; 640 px only for «Розділити транзакцію»; 900 px only for the receipt next to its original. */
export type DialogSize = "default" | "split" | "wide";
/**
 * Primary — `brand` fill; danger — `loss` text and 1.5 px border on white; secondary — 1 px `border-control`; quiet —
 * the CMP-01 text button (no fill, no border, `link` text): «Скасувати» of a form (DS-01@PoC AC1, lead 2026-12-03).
 */
export type DialogActionVariant = "primary" | "secondary" | "quiet" | "danger";

/** The CMP-01 class of each variant; danger keeps its own dialog look (`.ws-dialog-action[data-variant="danger"]`). */
const VARIANT_CLASS: Record<DialogActionVariant, string> = {
  primary: " ws-button-primary",
  secondary: "",
  quiet: " ws-button-quiet",
  danger: "",
};

export interface DialogAction {
  label: string;
  onClick: () => void;
  variant?: DialogActionVariant | undefined;
  /** Inactive: keeps its place in the focus order (`aria-disabled`); the reason goes in `note`. */
  disabled?: boolean | undefined;
  /** The main action's label while `busy` («Видаляємо…»); the label stays when left out. */
  busyLabel?: string | undefined;
  /** A form on a page: the button submits the form around it, so Enter in a field does too. */
  submit?: boolean | undefined;
}

export interface DialogProps {
  open: boolean;
  /** Esc, the backdrop (with `closeLabel`) and «✕» call it; the consumer sets `open` to false. */
  onClose: () => void;
  /** A question or a direct phrase («Видалити рахунок "Monobank"?»): the dialog's name. */
  title: string;
  /** The short explanation: the dialog's description. */
  text?: ReactNode;
  icon?: IconName | undefined;
  tone?: DialogTone | undefined;
  /** `role="alertdialog"` (dangerous actions); by default for the `danger` tone. */
  alert?: boolean | undefined;
  /** Centred only for short messages; left-aligned (32 px edge) once there are fields, options or lists. */
  align?: "center" | "start" | undefined;
  size?: DialogSize | undefined;
  /** The accessible name of «✕» («Закрити»). Left out for a dialog that requires a decision: no «✕», no backdrop close. */
  closeLabel?: string | undefined;
  /** Left to right in a row; the primary goes on top when they stack. */
  actions: readonly DialogAction[];
  /** The action is running: the main action (primary, else danger) shows its busy label, the others are inactive. */
  busy?: boolean | undefined;
  /** A failed action, starting with «Помилка»: shown inside, the dialog stays open. */
  error?: ReactNode;
  /** A line above the buttons (why an action is inactive); inactive actions are described by it. */
  note?: string | undefined;
  /** Where focus goes on opening; by default the first field, else the first safe action — never a danger one. */
  initialFocus?: RefObject<HTMLElement | null> | undefined;
  /**
   * `equal` (default): equal buttons of one width in a row, a column when they do not fit. `form`: the bar of a form
   * (CMP-21 «Форма створення…», п. 6–7) — the first action («Скасувати») at the start, the rest («Назад», «Далі»,
   * the main action) at the end, each as wide as its label.
   */
  bar?: "equal" | "form" | undefined;
  children?: ReactNode;
}

/* «Діалоги не накладаються» (CMP-21@PoC AC5): one dialog holds the screen; a later one waits until it closes. */
let holder: symbol | null = null;
const waiting: symbol[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const claim = (id: symbol) => {
  if (holder === null) holder = id;
  else if (holder !== id && !waiting.includes(id)) waiting.push(id);
  emit();
};
const release = (id: symbol) => {
  if (holder === id) holder = waiting.shift() ?? null;
  else waiting.splice(waiting.indexOf(id) >>> 0, 1);
  emit();
};

const FOCUSABLE =
  'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])';
const FIELD = 'input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])';

/**
 * Controls Tab reaches: not disabled, not taken out of the order (`tabindex="-1"`, an unavailable step), outside a
 * hidden or inert part (a form step that is not shown) and outside a tooltip.
 */
const reachable = (el: HTMLElement) =>
  !(el as HTMLButtonElement).disabled &&
  el.getAttribute("tabindex") !== "-1" &&
  !el.closest("[hidden]") &&
  !el.closest("[inert]") &&
  !el.closest('[role="tooltip"]');

const focusables = (root: HTMLElement): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(reachable);

/** A computed CSS length in px («12px» → 12; «normal» → 0). Layout sizes, not amounts. */
const px = (value: string): number => Number(value.replace(/px$/, "")) || 0;

/**
 * Whether the buttons do not fit one row. Design v1 draws equal buttons (the widest label's width times their count);
 * design v2 gives each its own width (CMP-21@ds FR 4), so their widths add up. Gaps are counted in both.
 */
function overflows(row: HTMLElement, equal: boolean): boolean {
  const buttons = [...row.querySelectorAll<HTMLElement>(".ws-dialog-action")];
  if (buttons.length < 2) return false;
  const style = getComputedStyle(row);
  const gap = px(style.columnGap);
  const widths = buttons.map((b) => {
    const s = getComputedStyle(b);
    const label = b.querySelector<HTMLElement>(".ws-dialog-action-label");
    return (
      (label?.getBoundingClientRect().width ?? 0) +
      px(s.paddingLeft) +
      px(s.paddingRight) +
      px(s.borderLeftWidth) +
      px(s.borderRightWidth)
    );
  });
  const total = equal ? Math.max(...widths) * widths.length : widths.reduce((sum, width) => sum + width, 0);
  return total + gap * (buttons.length - 1) > row.clientWidth + 0.5;
}

/**
 * CMP-21@ds FR 4 (design v2): where a button stands. With three or more the first is the third, quiet action at the
 * left; with two a quiet «Скасувати» of a form is the bordered pair of the main action. Design v1 reads neither.
 */
function placeOf(actions: readonly DialogAction[], action: DialogAction): "aside" | "paired" | undefined {
  if (action !== actions[0] || action.variant === "primary" || action.variant === "danger") return undefined;
  if (actions.length > 2) return "aside";
  return actions.length === 2 && action.variant === "quiet" ? "paired" : undefined;
}

/** Tag, explicit role and name (aria-label, else the text) of the element that opened a dialog. */
function openerIdentity(node: HTMLElement) {
  return {
    tag: node.tagName,
    role: node.getAttribute("role"),
    name: (node.getAttribute("aria-label") ?? node.textContent ?? "").trim(),
  };
}

/**
 * The one connected element with the same tag, explicit role and name as a redrawn opener. Elements inside the
 * closing dialog and inert, hidden, disabled or invisible ones are skipped. Several equal matches (a «Змінити» per
 * row) cannot be told apart, so none is chosen: focus then takes the item's fallback.
 */
function findSuccessor(key: ReturnType<typeof openerIdentity>, closing: HTMLElement): HTMLElement | null {
  if (!key.name) return null;
  const hits = [...document.querySelectorAll<HTMLElement>(key.tag.toLowerCase())].filter((n) => {
    if (closing.contains(n) || n.closest("[inert], [hidden], [aria-hidden='true']")) return false;
    if (n.matches(":disabled") || (typeof n.checkVisibility === "function" && !n.checkVisibility()))
      return false;
    const id = openerIdentity(n);
    return id.role === key.role && id.name === key.name;
  });
  return hits.length === 1 ? hits[0]! : null;
}

/**
 * CMP-21@PoC Dialog — the base: one template for every dialog (scrim with a 2 px blur, the 16 px container with
 * `shadow-dialog`, the icon tile, title and explanation, optional content, the light action bar), opened as a modal
 * `<dialog>` in the browser's top layer. Focus moves in and stays in, Esc closes, focus returns to the opener; a danger
 * action never gets focus by default. Only the body scrolls when content is taller than the window allows: the action
 * bar stays in place. Forms with steps and the typed-word confirmation are built on it (CMP-21 b).
 */
export function Dialog({
  open,
  onClose,
  title,
  text,
  icon,
  tone = "info",
  alert,
  align,
  size = "default",
  closeLabel,
  actions,
  busy = false,
  error,
  note,
  initialFocus,
  bar = "equal",
  children,
}: DialogProps) {
  const [slot] = useState(() => Symbol("dialog"));
  const { t } = useI18n();
  // A date field inside holds a text it did not take: the main action waits for it (UX guide 6.6).
  const dates = useRefusedDates();
  const reasonLine = note ?? (dates.any ? t("date.blocked") : undefined);
  const current = useSyncExternalStore(
    subscribe,
    () => holder,
    () => null,
  );
  const shown = open && current === slot;
  const ref = useRef<HTMLDialogElement | null>(null);
  const [root, setRoot] = useState<HTMLDialogElement | null>(null);
  const actionsRef = useRef<HTMLDivElement | null>(null);
  // The column the buttons stack in, if any, and the design that stacked them.
  const [stack, setStack] = useState<"v1" | "v2" | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [scrolls, setScrolls] = useState(false);
  const pressedOnBackdrop = useRef(false);
  const setDialog = useCallback((el: HTMLDialogElement | null) => {
    ref.current = el;
    setRoot(el);
  }, []);
  const base = useId();
  const titleId = `${base}-title`;
  const textId = `${base}-text`;
  const noteId = `${base}-note`;

  useEffect(() => {
    if (!open) return;
    claim(slot);
    return () => release(slot);
  }, [open, slot]);

  // Open as a modal, move focus in; on close, give focus back to the element that opened it.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!shown || !el) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const openerKey = opener ? openerIdentity(opener) : null;
    if (typeof el.showModal === "function") {
      if (!el.open) el.showModal();
    } else el.setAttribute("open", "");
    const field = [...el.querySelectorAll<HTMLElement>(`.ws-dialog-content :is(${FIELD})`)].find(reachable);
    const safe =
      el.querySelector<HTMLElement>(
        '.ws-dialog-action[data-variant="secondary"], .ws-dialog-action[data-variant="quiet"]',
      ) ?? el.querySelector<HTMLElement>('.ws-dialog-action:not([data-variant="danger"])');
    const target = initialFocus?.current ?? field ?? safe ?? el.querySelector<HTMLElement>(".ws-dialog-box");
    target?.focus();
    // Focus that lands outside (a programmatic focus elsewhere) is brought back in.
    const keepIn = (e: FocusEvent) => {
      if (e.target instanceof Node && !el.contains(e.target)) (focusables(el)[0] ?? el).focus();
    };
    document.addEventListener("focusin", keepIn);
    return () => {
      document.removeEventListener("focusin", keepIn);
      if (typeof el.close === "function" && el.open) el.close();
      // DS-14@PoC EC1: an opener redrawn while the dialog was open is replaced by the element with the same role and name.
      if (opener?.isConnected) opener.focus();
      else if (openerKey) findSuccessor(openerKey, el)?.focus();
    };
    // `initialFocus` is read once on opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  // The buttons in one row, or a full-width column (main action on top) when they do not fit. In design v2 a narrow
  // confirmation first widens to the full 560 px (CMP-21@ds FR 4), and a form bar stacks by the same rule.
  useLayoutEffect(() => {
    const row = actionsRef.current;
    const box = ref.current;
    if (!shown || !row || !box) return;
    const v2 = designNear(row) === "v2";
    if (bar === "form" && !v2) return;
    const measure = () => {
      // While the action runs a widened dialog keeps its layout: the busy label must not make it jump to 440 px.
      if (busy && box.hasAttribute("data-wide")) return;
      box.removeAttribute("data-wide");
      let over = overflows(row, !v2);
      if (over && v2) {
        box.setAttribute("data-wide", "");
        over = overflows(row, false);
      }
      setStack(over ? (v2 ? "v2" : "v1") : null);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    // v2 buttons take their labels' widths, so a label that grows late (a font, a translation) can leave the row's size
    // alone. No loop: labels never wrap, so the widths read are the same in a row and in a column.
    if (v2) row.querySelectorAll(".ws-dialog-action").forEach((button) => ro.observe(button));
    return () => ro.disconnect();
  }, [shown, actions, bar, busy]);

  // A body taller than the dialog allows is a keyboard stop of its own (WebKit never makes a scroller focusable, and
  // Chromium's implicit stop is outside the trap's list): Tab reaches it, arrows scroll it, then Tab goes on.
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!shown || !body) return;
    const measure = () => setScrolls(body.scrollHeight > body.clientHeight + 0.5);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    [...body.children].forEach((child) => ro.observe(child));
    return () => ro.disconnect();
  }, [shown, children, error]);

  if (!shown || typeof document === "undefined") return null;

  const close = () => {
    if (!busy) onClose();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDialogElement>) => {
    if (e.key === "Escape") {
      // An open tooltip inside took this Esc (it calls preventDefault): the dialog stays.
      if (e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key !== "Tab" || !ref.current) return;
    const list = focusables(ref.current);
    if (list.length === 0) {
      e.preventDefault();
      return;
    }
    const first = list[0]!;
    const last = list[list.length - 1]!;
    const active = document.activeElement;
    const inside =
      active instanceof Node && ref.current.contains(active) && list.includes(active as HTMLElement);
    if (e.shiftKey && (active === first || !inside)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !inside)) {
      e.preventDefault();
      first.focus();
    }
  };

  // A press that starts and ends on the backdrop closes a dismissible dialog (the box fills the dialog element).
  const onMouseDown = (e: MouseEvent<HTMLDialogElement>) => {
    pressedOnBackdrop.current = e.target === e.currentTarget;
  };
  const onClick = (e: MouseEvent<HTMLDialogElement>) => {
    if (closeLabel && pressedOnBackdrop.current && e.target === e.currentTarget) close();
    pressedOnBackdrop.current = false;
  };

  const isAlert = alert ?? tone === "danger";
  const alignment = align ?? (children ? "start" : "center");

  return createPortal(
    <dialog
      ref={setDialog}
      className="ws-dialog"
      role={isAlert ? "alertdialog" : undefined}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={text ? textId : undefined}
      aria-busy={busy || undefined}
      data-size={size}
      data-align={alignment}
      onKeyDown={onKeyDown}
      onCancel={(e) => e.preventDefault()}
      onMouseDown={onMouseDown}
      onClick={onClick}
    >
      <PortalRootContext.Provider value={root}>
        <div className="ws-dialog-box" tabIndex={-1}>
          {closeLabel ? (
            <IconButton
              icon="close"
              label={closeLabel}
              className="ws-dialog-close"
              aria-disabled={busy || undefined}
              onClick={close}
            />
          ) : null}
          <div
            ref={bodyRef}
            className="ws-dialog-body"
            tabIndex={scrolls ? 0 : undefined}
            role={scrolls ? "region" : undefined}
            aria-labelledby={scrolls ? titleId : undefined}
          >
            <div className="ws-dialog-head">
              {icon ? (
                <span className="ws-dialog-icon" data-tone={tone}>
                  <Icon name={icon} size={24} />
                </span>
              ) : null}
              <h2 id={titleId} className="ws-dialog-title">
                {title}
              </h2>
              {text ? (
                <p id={textId} className="ws-dialog-text">
                  {text}
                </p>
              ) : null}
            </div>
            {children ? (
              <div className="ws-dialog-content">
                <RefusedDates.Provider value={dates.report}>{children}</RefusedDates.Provider>
              </div>
            ) : null}
            {error ? (
              <div className="ws-dialog-error" role="alert">
                {error}
              </div>
            ) : null}
          </div>
          <Foot
            actions={actions}
            note={reasonLine}
            noteId={noteId}
            busy={busy}
            bar={bar}
            blocked={dates.any}
            stack={stack}
            rowRef={actionsRef}
          />
        </div>
      </PortalRootContext.Provider>
    </dialog>,
    document.body,
  );
}

/** The bottom of a form: the reason line above the buttons. One for the dialogs and the forms on a page. */
function Foot({
  actions,
  note,
  noteId,
  busy,
  bar,
  stack = null,
  rowRef,
  page,
  blocked,
}: {
  actions: readonly DialogAction[];
  note: string | undefined;
  noteId: string;
  busy: boolean;
  bar: "equal" | "form";
  stack?: "v1" | "v2" | null;
  rowRef?: RefObject<HTMLDivElement | null>;
  page?: boolean;
  /** A field refused what was typed: the main action waits. */
  blocked?: boolean;
}) {
  // The main action: the primary, or the danger action of a confirmation («Видалити рахунок»).
  const main = actions.find((a) => a.variant === "primary") ?? actions.find((a) => a.variant === "danger");
  // Stacked, the primary goes on top; in design v2 the main action does, a `danger` one too (CMP-21@ds FR 4).
  const onTop = (a: DialogAction) => (stack === "v2" ? a === main : a.variant === "primary");
  const ordered = stack ? [...actions].sort((a, b) => Number(onTop(b)) - Number(onTop(a))) : actions;
  return (
    <div className="ws-dialog-foot" data-page={page || undefined}>
      {note ? (
        <p id={noteId} className="ws-disabled-reason ws-dialog-note">
          {bar === "form" ? <Icon name="info" size={16} /> : null}
          <span>{note}</span>
        </p>
      ) : bar === "form" ? (
        // A form keeps the line's room while every button is active, so the bar never moves (AC21).
        <p className="ws-dialog-note" data-empty="true" aria-hidden="true" />
      ) : null}
      <div ref={rowRef} className="ws-dialog-actions" data-bar={bar} data-layout={stack ? "column" : "row"}>
        {ordered.map((a) => {
          const loading = busy && a === main;
          const inactive = !loading && (busy || Boolean(a.disabled) || (Boolean(blocked) && a === main));
          return (
            <ActionButton
              key={a.label}
              action={a}
              place={placeOf(actions, a)}
              loading={loading}
              inactive={inactive}
              reason={inactive ? note : undefined}
              reasonId={noteId}
            />
          );
        })}
      </div>
    </div>
  );
}

export interface FormFooterProps {
  /** «Скасувати» (quiet) first, the main action last: the order of every form. */
  actions: readonly DialogAction[];
  /** Why the main action is inactive, shown above the buttons. */
  note?: string | undefined;
  busy?: boolean | undefined;
}

/** The bar of a form that is a page, not a dialog: the same order, places and reason line as in `FormDialog`. */
export function FormFooter({ actions, note, busy = false }: FormFooterProps) {
  const noteId = `${useId()}-note`;
  return <Foot actions={actions} note={note} noteId={noteId} busy={busy} bar="form" page />;
}

/**
 * One button of the action bar. Inactive: it keeps its focus place (`aria-disabled`), presses, Enter and Space do
 * nothing, it is described by the reason line above the buttons, and hover or focus shows the same reason in a
 * tooltip (CMP-21 «Перевірка полів…», AC18).
 */
function ActionButton({
  action,
  place,
  loading,
  inactive,
  reason,
  reasonId,
}: {
  action: DialogAction;
  place: "aside" | "paired" | undefined;
  loading: boolean;
  inactive: boolean;
  reason: string | undefined;
  reasonId: string;
}) {
  const variant = action.variant ?? "secondary";
  const { triggerProps, tooltip } = useTooltip(reason ?? "", Boolean(reason));
  return (
    <>
      <button
        ref={triggerProps?.ref}
        type={action.submit ? "submit" : "button"}
        className={`ws-button ws-dialog-action${VARIANT_CLASS[variant]}`}
        data-variant={variant}
        data-place={place}
        aria-disabled={inactive || undefined}
        aria-busy={loading || undefined}
        aria-describedby={reason ? reasonId : undefined}
        onClick={(e) => {
          if (inactive || loading) e.preventDefault();
          else action.onClick();
        }}
        onMouseEnter={triggerProps?.onMouseEnter}
        onMouseLeave={triggerProps?.onMouseLeave}
        onFocus={triggerProps?.onFocus}
        onBlur={triggerProps?.onBlur}
        onMouseDown={triggerProps?.onMouseDown}
      >
        <span className="ws-dialog-action-label">
          {loading && action.busyLabel ? action.busyLabel : action.label}
        </span>
      </button>
      {tooltip}
    </>
  );
}
