import { useCallback, useEffect, useState } from "react";
import { outcome, useAuthApi } from "../auth/api.ts";
import { userHash } from "./sortStore.ts";

const PREFIX = "ws:columns:";

/** CMP-63@PoC v2 AC3: like the sort (CMP-62), the hidden columns are kept in this browser, per user and per list. */
export function userColumnsKey(list: string, email: string): string {
  return `${PREFIX}${list}:${userHash(email)}`;
}

/** The saved hidden keys limited to `allowed`, or null: nothing saved, another shape, or storage missing or throwing. */
export function loadHidden(key: string, allowed: readonly string[]): string[] | null {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((k): k is string => typeof k === "string" && allowed.includes(k));
  } catch {
    return null;
  }
}

export function saveHidden(key: string, hidden: readonly string[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(hidden));
  } catch {
    // storage blocked or full: the choice still applies for this visit
  }
}

/**
 * The hidden columns of one list for the signed-in user: restored once `GET /v1/session` answers, saved on every
 * change, emptied (the default set) by `reset`. `required` keys are never hidden.
 */
export function useHiddenColumns(list: string, allowed: readonly string[], required: readonly string[]) {
  const api = useAuthApi();
  const [key, setKey] = useState<string | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    void outcome(api.GET("/v1/session")).then((o) => {
      if (!live || !o.ok) return;
      const k = userColumnsKey(list, o.data.email);
      setKey(k);
      const saved = loadHidden(k, allowed);
      if (saved) setHidden(new Set(saved.filter((c) => !required.includes(c))));
    });
    return () => {
      live = false;
    };
    // allowed and required are constants of the list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, list]);
  const set = useCallback(
    (next: ReadonlySet<string>) => {
      setHidden(next);
      if (key !== null) saveHidden(key, [...next]);
    },
    [key],
  );
  const toggle = useCallback(
    (column: string, visible: boolean) => {
      const next = new Set(hidden);
      if (visible) next.delete(column);
      else if (!required.includes(column)) next.add(column);
      set(next);
    },
    [hidden, required, set],
  );
  const reset = useCallback(() => set(new Set()), [set]);
  return { hidden, toggle, reset };
}
