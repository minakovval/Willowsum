import type { MouseEvent } from "react";
import { holdHash } from "./held.ts";
import { canonicalPath, resolveRoute } from "./routes.ts";
import { hrefFor, pathFromHash } from "./useHashPath.ts";

/**
 * UX-09@ds FR «дія, розпочата з екрана… повертає на той самий екран» (UX guide 11.5): where the person came from inside
 * the app. Every history entry of this document gets its position (`history.state.wsPos`), so closing or finishing a
 * screen travels back to the entry it was opened from: the browser brings that entry's whole address (month, tab,
 * query) and its `history.state` back, and «Назад» does not return to the closed screen.
 *
 * The target is only ever an entry this document has shown itself: no address is read from a parameter, stored or
 * logged. After a reload or on a direct link nothing is known and the screen's own fallback applies.
 *
 * CMP-21@ds FR 6: it also holds a navigation that would lose input. The browser is taken back to the form's entry
 * (positions stay true), the form asks, and «Не зберігати» travels to where the person was heading.
 */
const entries = new Map<number, string>();
const scrolls = new Map<number, number>();
let current = 0;
let replacing = false;
let leaving = false;
let pending: { position: number; y: number } | null = null;

/** How long a returned-to page may take to grow tall enough for its old scroll position. */
const RESTORE_MS = 2000;

/** A form holding input that leaving would lose. */
export interface LeaveGuard {
  /** Would showing `path` lose the input? */
  blocks(path: string): boolean;
  /** Asks the person; `proceed` goes where they were heading (once the guard no longer blocks). */
  ask(proceed: () => void): void;
}
const guards: LeaveGuard[] = [];
let holding: { from: number; guard: LeaveGuard; proceed: () => void } | null = null;

/** Registers a guard; the latest one that blocks is asked. Returns its removal. */
export function guardLeaving(guard: LeaveGuard): () => void {
  guards.push(guard);
  return () => void guards.splice(guards.indexOf(guard) >>> 0, 1);
}

/** The guard to ask before `hash` is shown. The session's end and sign-out (the sign-in screens) are never held. */
function guardOf(hash: string): LeaveGuard | undefined {
  if (!hash.startsWith("#/")) return undefined;
  const path = canonicalPath(pathFromHash(hash));
  if (resolveRoute(path).kind === "auth") return undefined;
  return [...guards].reverse().find((guard) => guard.blocks(path));
}

/** Takes the browser back to the form's entry when the new address would lose input; `true` when it does. */
function hold(event?: Event): boolean {
  const stamped = positionOf(window.history.state);
  if (holding) {
    const { from, guard, proceed } = holding;
    holding = null;
    holdHash(null);
    if (stamped !== from) return false;
    event?.stopImmediatePropagation();
    guard.ask(proceed);
    return true;
  }
  const guard = replacing ? undefined : guardOf(window.location.hash);
  if (!guard) return false;
  let target = stamped;
  if (target === null) {
    // A new entry (a link): it gets its position before the way back, so «Не зберігати» can travel to it.
    scrolls.set(current, window.scrollY);
    target = current + 1;
    for (const position of entries.keys()) if (position > current) entries.delete(position);
    stamp(target);
    entries.set(target, window.location.hash);
  }
  const delta = target - current;
  if (delta === 0) return false;
  const restore = pending;
  pending = null;
  leaving = false;
  holding = {
    from: current,
    guard,
    proceed: () => {
      pending = restore;
      window.history.go(delta);
    },
  };
  holdHash(entries.get(current) ?? null);
  event?.stopImmediatePropagation();
  window.history.go(-delta);
  return true;
}

const positionOf = (state: unknown): number | null => {
  const position = (state as { wsPos?: unknown } | null)?.wsPos;
  return typeof position === "number" ? position : null;
};

function stamp(position: number) {
  window.history.replaceState({ ...window.history.state, wsPos: position }, "");
}

function record(event?: Event) {
  if (hold(event)) return;
  const stamped = positionOf(window.history.state);
  if (stamped !== null) current = stamped;
  else {
    if (!replacing) {
      scrolls.set(current, window.scrollY);
      current += 1;
    }
    // A new entry: what was ahead of it is gone from the browser's history.
    for (const position of entries.keys()) if (position > current) entries.delete(position);
    stamp(current);
  }
  replacing = false;
  leaving = false;
  entries.set(current, window.location.hash);
  if (pending?.position === current) restoreScroll(pending.y);
  pending = null;
}

/** Puts the old position back once the page is tall enough for it; the person's own input cancels it. */
function restoreScroll(y: number) {
  if (y <= 0) return;
  const deadline = Date.now() + RESTORE_MS;
  const inputs = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
  };
  for (const type of inputs) window.addEventListener(type, cancel, { once: true, passive: true });
  const frame = () => {
    const tall = document.documentElement.scrollHeight - window.innerHeight >= y;
    if (!cancelled && !tall && Date.now() < deadline) return void window.requestAnimationFrame(frame);
    for (const type of inputs) window.removeEventListener(type, cancel);
    if (!cancelled) window.scrollTo(0, y);
  };
  // After the router has scrolled the new page to the top.
  window.requestAnimationFrame(frame);
}

function start() {
  const stamped = positionOf(window.history.state);
  current = stamped ?? 0;
  if (stamped === null) stamp(current);
  entries.set(current, window.location.hash);
}

if (typeof window !== "undefined") {
  start();
  // Registered at import, so it runs before the router and the pages react to the same change.
  window.addEventListener("hashchange", record);
}

/** `location.replace` of a route: the new address takes the place of the shown entry, positions stay true. */
export function replaceRoute(href: string): void {
  if (window.location.hash === href) return;
  const guard = guardOf(href);
  if (guard) {
    leaving = false;
    return guard.ask(() => replaceRoute(href));
  }
  replacing = true;
  window.location.replace(href);
}

export interface LeaveOptions {
  /** The paths of the screen being left: they are never where the person came from. */
  readonly own: (path: string) => boolean;
  /** Origins this way out may return to; any other origin leads to the fallback. */
  readonly accept?: (path: string) => boolean;
}

/** The position of the screen the current one was opened from; `null` when it is not known. */
function originOf({ own, accept }: LeaveOptions): number | null {
  for (let position = current - 1; position >= 0; position--) {
    const hash = entries.get(position);
    if (hash === undefined) return null;
    if (!hash.startsWith("#/")) continue;
    const path = canonicalPath(pathFromHash(hash));
    const { kind } = resolveRoute(path);
    // Never back past sign-in: what is behind it belongs to another session.
    if (kind === "auth") return null;
    if (kind === "notFound" || kind === "gallery" || own(path)) continue;
    return !accept || accept(path) ? position : null;
  }
  return null;
}

/** Closes or finishes a screen: back to where the person came from, otherwise `fallback` in this entry's place. */
export function leave(fallback: string, options: LeaveOptions): void {
  if (leaving) return;
  const position = originOf(options);
  if (position === null) return replaceRoute(hrefFor(fallback));
  leaving = true;
  pending = { position, y: scrolls.get(position) ?? 0 };
  window.history.go(position - current);
}

/** `leave` for a link whose `href` is the fallback: a click with a modifier keeps the browser's own behaviour. */
export function leaveOnClick(event: MouseEvent, fallback: string, options: LeaveOptions): void {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  leave(fallback, options);
}

/** Tests only: what a reload leaves — the shown entry and nothing about the ones before it. */
export function resetOrigin(): void {
  forgetOrigins();
  stamp(current);
  entries.set(current, window.location.hash);
}

/** Tests only: nothing is known, not even the shown entry (another test's last screen is not an origin). */
export function forgetOrigins(): void {
  entries.clear();
  scrolls.clear();
  replacing = false;
  leaving = false;
  pending = null;
  holding = null;
  holdHash(null);
}
