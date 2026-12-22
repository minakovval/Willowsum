import { useEffect, useRef } from "react";
import type { MessageKey } from "@willowsum/i18n";
import { ACCOUNTS, BUDGET, GOALS, TRANSACTIONS, type PageDef } from "./routes.ts";
import { hrefFor } from "./useHashPath.ts";

/** What a shortcut does: the list of shortcuts, the «Додати» menu, or a page. */
export type ShortcutAction =
  { kind: "help" } | { kind: "search" } | { kind: "add" } | { kind: "go"; path: string; page: MessageKey };

/**
 * One single-key shortcut or a two-key sequence. `codes` are physical keys (`KeyboardEvent.code`), so the shortcuts
 * work in the Ukrainian layout too; `keys` are the characters shown in the list (the English layout's).
 */
export interface Shortcut {
  keys: readonly string[];
  codes: readonly string[];
  /** «?» is Shift with the «/» key; the letters are pressed without Shift. */
  shift: boolean;
  label: MessageKey;
  action: ShortcutAction;
}

const go = (code: string, key: string, page: PageDef): Shortcut => ({
  keys: ["G", key],
  codes: ["KeyG", code],
  shift: false,
  label: "shortcuts.go",
  action: { kind: "go", path: page.path, page: page.label },
});

/**
 * DS-01@PoC FR 11 (and CMP-69@PoC «Клавіатура»): the one registry that both handles the keys and builds the «?» list.
 */
export const SHORTCUTS: readonly Shortcut[] = [
  { keys: ["?"], codes: ["Slash"], shift: true, label: "shortcuts.help", action: { kind: "help" } },
  { keys: ["/"], codes: ["Slash"], shift: false, label: "shortcuts.search", action: { kind: "search" } },
  { keys: ["N"], codes: ["KeyN"], shift: false, label: "shortcuts.add", action: { kind: "add" } },
  go("KeyT", "T", TRANSACTIONS),
  go("KeyB", "B", BUDGET),
  go("KeyG", "G", GOALS),
  go("KeyA", "A", ACCOUNTS),
];

/** How long the second key of a sequence («G», then «T») is awaited. */
const SEQUENCE_MS = 1500;

/** A field takes the keys: input, textarea, select or editable text. */
const isEditable = (el: EventTarget | null): boolean =>
  el instanceof HTMLElement &&
  (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");

/** An open menu has its own keys (arrows, an item's letter). */
const inMenu = (el: EventTarget | null): boolean =>
  el instanceof Element && el.closest("[role='menu']") !== null;

/** DS-01@PoC FR 11: a window that is open (a dialog, a modal sheet) takes the keys: the shortcuts wait. */
const windowOpen = (): boolean =>
  document.querySelector("[role='dialog'], [role='alertdialog'], [aria-modal='true']") !== null;

const matches = (s: Shortcut, e: KeyboardEvent, at: number): boolean =>
  s.codes[at] === e.code && (at > 0 || s.shift === e.shiftKey);

export interface ShortcutHandlers {
  onHelp: () => void;
  onAdd: () => void;
  onSearch: () => void;
}

/**
 * Listens on the document. Nothing acts while the focus is in a field or a menu, a window is open, or Ctrl, Alt or
 * Cmd is held (those stay the browser's). A first key that is not followed by a page drops the sequence, and the key
 * that came instead acts on its own.
 */
export function useShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });
  useEffect(() => {
    let pending: { code: string; since: number } | null = null;
    const run = (s: Shortcut, e: KeyboardEvent) => {
      e.preventDefault();
      if (s.action.kind === "help") latest.current.onHelp();
      else if (s.action.kind === "add") latest.current.onAdd();
      else if (s.action.kind === "search") latest.current.onSearch();
      else window.location.hash = hrefFor(s.action.path);
    };
    const onKey = (e: KeyboardEvent) => {
      // A held key repeats its keydown: «G» held must not read as «G» «G».
      if (e.repeat) return;
      if (
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        isEditable(e.target) ||
        inMenu(e.target) ||
        windowOpen()
      ) {
        pending = null;
        return;
      }
      const now = e.timeStamp;
      if (pending !== null) {
        const first = pending;
        pending = null;
        if (now - first.since <= SEQUENCE_MS) {
          const second = SHORTCUTS.find(
            (s) => s.codes.length === 2 && s.codes[0] === first.code && matches(s, e, 1),
          );
          if (second) return run(second, e);
        }
      }
      const single = SHORTCUTS.find((s) => s.codes.length === 1 && matches(s, e, 0));
      if (single) return run(single, e);
      if (SHORTCUTS.some((s) => s.codes.length === 2 && matches(s, e, 0)))
        pending = { code: e.code, since: now };
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
