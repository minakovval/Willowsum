import { useCallback, useEffect, useState } from "react";
import { outcome, useAuthApi } from "../auth/api.ts";
import { SORTABLE, type ListView } from "./list.ts";

type Sort = ListView["sort"];

const PREFIX = "ws:sort:";

/**
 * CMP-62@PoC AC3 (lead decision, wave-4.md): the chosen sort is kept in this browser's `localStorage`, per user and
 * per list, with no server. The key carries a hash of the signed-in user's e-mail, never the address itself.
 */
export function userHash(email: string): string {
  let h = 0x811c9dc5;
  for (const ch of email.trim().toLowerCase()) {
    h ^= ch.codePointAt(0)!;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16);
}

export function userSortKey(list: string, email: string): string {
  return `${PREFIX}${list}:${userHash(email)}`;
}

const isSort = (v: unknown): v is Sort => {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    (SORTABLE as readonly unknown[]).includes(s.column) && (s.direction === "asc" || s.direction === "desc")
  );
};

/** The saved sort, or null: nothing saved, a value of another shape, or storage that is missing or throws. */
export function loadSort(key: string): Sort | null {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return isSort(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Saving never breaks sorting: without storage the sort lasts until the list is left. */
export function saveSort(key: string, sort: Sort): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(sort));
  } catch {
    // storage blocked or full: the sort still applies for this visit
  }
}

/**
 * Who the sort belongs to: the key for the signed-in user of `GET /v1/session`, null until it answers (or when it
 * does not). A new user gets a new key, so one user's sort is never applied to another.
 */
export function useSortKey(list: string): string | null {
  const api = useAuthApi();
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void outcome(api.GET("/v1/session")).then((o) => {
      if (live) setKey(o.ok ? userSortKey(list, o.data.email) : null);
    });
    return () => {
      live = false;
    };
  }, [api, list]);
  return key;
}

/** Applies the user's saved sort once the key is known, and returns the saver for a sort the user picks. */
export function useSavedSort(
  key: string | null,
  current: Sort,
  fallback: Sort,
  apply: (sort: Sort) => void,
): (sort: Sort) => void {
  useEffect(() => {
    if (key === null) return;
    const saved = loadSort(key) ?? fallback;
    if (saved.column !== current.column || saved.direction !== current.direction) apply(saved);
    // only when the user (the key) changes: a later pick is saved by `save`, not re-applied
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return useCallback(
    (sort: Sort) => {
      if (key !== null) saveSort(key, sort);
    },
    [key],
  );
}
