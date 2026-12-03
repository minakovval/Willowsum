import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ApiClient, paths } from "@willowsum/api-contract";
import { isUnavailable, outcome, useAuthApi, type Outcome } from "../auth/api.ts";

/** The caller's space of `GET /v1/space` (ACC-08@PoC FR 2, FR 5; ACC-06@PoC FR 1; module `household`). */
export type Space = paths["/v1/space"]["get"]["responses"]["200"]["content"]["application/json"];

/**
 * The space as one store per API client, so the profile at the bottom of the sidebar (FR 2) and «Налаштування →
 * Простір» (FR 5) show the same name and a rename shows in both at once. The space is asked for once per client;
 * a failed answer leaves the profile with its placeholder.
 */
interface Store {
  space: Space | null;
  asked: boolean;
  /** The last failed answer while no space is known (ARC-03@PoC FR 7: a screen that needs the zone shows it). */
  failure: Exclude<Outcome<unknown>, { ok: true }> | null;
  /** Bumped by `forgetSpace`: an answer to a request sent under an earlier generation belongs to the previous session. */
  generation: number;
  readonly listeners: Set<() => void>;
}
const stores = new WeakMap<ApiClient, Store>();

function storeOf(api: ApiClient): Store {
  let store = stores.get(api);
  if (!store) {
    store = { space: null, asked: false, failure: null, generation: 0, listeners: new Set() };
    stores.set(api, store);
  }
  return store;
}

/** A space the server answered with (a load or a rename) becomes the one every view shows. */
export function publishSpace(api: ApiClient, space: Space): void {
  const store = storeOf(api);
  store.space = space;
  store.asked = true;
  store.failure = null;
  for (const listener of store.listeners) listener();
}

/**
 * A new session (sign-in) forgets the space of the one before, so the profile never shows another account's space
 * name; the next view asks again.
 */
export function forgetSpace(api: ApiClient): void {
  const store = storeOf(api);
  store.space = null;
  store.asked = false;
  store.failure = null;
  store.generation += 1;
  for (const listener of store.listeners) listener();
}

/** ACC-08@PoC FR 2: the name of the caller's space for the profile, or null until it is known. */
export function useSpaceName(): string | null {
  const api = useAuthApi();
  const store = storeOf(api);
  const subscribe = useCallback(
    (listener: () => void) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    [store],
  );
  const name = useSyncExternalStore(subscribe, () => store.space?.name ?? null);
  useEffect(() => askOnce(api), [api]);
  return name;
}

/** Marks the space as asked for; true when nobody asked before. */
function claim(api: ApiClient): boolean {
  const store = storeOf(api);
  if (store.asked) return false;
  store.asked = true;
  return true;
}

function askOnce(api: ApiClient): void {
  if (!claim(api)) return;
  const store = storeOf(api);
  const generation = store.generation;
  if (store.failure) {
    // Asking again: the screens that wait for the zone show their loading state, not the old failure.
    store.failure = null;
    for (const listener of store.listeners) listener();
  }
  void outcome(api.GET("/v1/space")).then((o) => {
    // A sign-in since the request left: the answer is the previous session's, drop it (success or failure).
    if (store.generation !== generation) return;
    if (o.ok) publishSpace(api, o.data);
    else {
      // No session yet (401) or another failure: ask again on the next view instead of keeping the placeholder.
      // The function switched off (404) is an answer, not a failure to repeat: asking again on every mount would
      // flip the screens between loading and ready for ever.
      store.asked = isFunctionOff(o);
      store.failure = o;
      for (const listener of store.listeners) listener();
    }
  });
}

/** What a screen knows about the space's time zone: not yet, the IANA name, or the failure of `GET /v1/space`. */
export type SpaceZone =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly timeZone: string }
  | {
      readonly kind: "error";
      readonly failure: Exclude<Outcome<unknown>, { ok: true }>;
      readonly retry: () => void;
    };

/**
 * The zone of a space while `household.space-settings` is off: it cannot be changed, so the server's `today(space)`
 * uses the column default of household migration 0006. Exact, not a guess; the one place besides space/today.tsx
 * that names it (the guard allows both).
 */
const DEFAULT_ZONE = "Europe/Kyiv";

/** `GET /v1/space` answered 404 of the switched-off function (not 503 of a module, not 401, 5xx or a network failure). */
const isFunctionOff = (o: Exclude<Outcome<unknown>, { ok: true }>): boolean =>
  o.kind === "problem" && o.problem.code === "NOT_FOUND";

/**
 * ARC-03@PoC FR 7: the time zone of the caller's space from the same store as the profile (asked once per client; a
 * change in «Налаштування → Простір» shows at once). With the function switched off (404) the zone is the default one, `ready`. Another failure keeps the screen in its error state until «retry».
 * `ask` false: a caller that already has its date reads the store without asking the API.
 */
export function useSpaceZone(ask = true): SpaceZone {
  const api = useAuthApi();
  const store = storeOf(api);
  const subscribe = useCallback(
    (listener: () => void) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    [store],
  );
  const timeZone = useSyncExternalStore(subscribe, () => store.space?.timeZone ?? null);
  const failure = useSyncExternalStore(subscribe, () => store.failure);
  useEffect(() => {
    if (ask) askOnce(api);
  }, [api, ask]);
  const retry = useCallback(() => askOnce(api), [api]);
  if (timeZone !== null) return { kind: "ready", timeZone };
  if (failure && isFunctionOff(failure)) return { kind: "ready", timeZone: DEFAULT_ZONE };
  if (failure) return { kind: "error", failure, retry };
  return { kind: "loading" };
}

/**
 * The space for S-200. `off` — the function is switched off for the space (flag `household.space-settings`: 404 as
 * an unknown path) or its module is (503). `error` carries the problem's support code for «Код: …».
 */
export type SpaceState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly space: Space }
  | { readonly kind: "off" }
  | { readonly kind: "error"; readonly supportId?: string };

export function useSpace(): { state: SpaceState; retry: () => void } {
  const api = useAuthApi();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<SpaceState>({ kind: "loading" });

  useEffect(() => {
    let live = true;
    // The page asks itself; the profile does not ask again.
    claim(api);
    const generation = storeOf(api).generation;
    void outcome(api.GET("/v1/space")).then((o) => {
      if (!live) return;
      if (o.ok) {
        if (storeOf(api).generation === generation) publishSpace(api, o.data);
        setState({ kind: "ready", space: o.data });
      } else if (isUnavailable(o)) setState({ kind: "off" });
      else
        setState(
          o.kind === "problem" && o.supportId ? { kind: "error", supportId: o.supportId } : { kind: "error" },
        );
    });
    return () => {
      live = false;
    };
  }, [api, attempt]);

  const retry = useCallback(() => {
    setState({ kind: "loading" });
    setAttempt((n) => n + 1);
  }, []);
  return { state, retry };
}
