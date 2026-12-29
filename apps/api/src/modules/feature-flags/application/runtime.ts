import { FLAGS, isOnFor, MAX_REQUIRES_DEPTH, storedOrDefault, type FlagKey } from "../domain/index.ts";
import type { FlagSnapshot, FlagStore } from "./ports.ts";

/**
 * How old the cached state may get before a request reloads it. A kill switch or a rollout change made
 * through FlagAdmin reaches every API process within this time, without a release (CICD-06 FR 3: ≤ 1 min).
 */
export const REFRESH_MS = 15_000;
/**
 * The bound CICD-06 FR 3 sets for a kill switch to take effect. It also bounds how old the state in force may
 * get: state read more than this long ago (the reloads failed or hang) is not used — every module answers
 * «temporarily unavailable» and the api role is not ready — so a kill switch can never be missed for longer.
 */
export const KILL_SWITCH_MAX_DELAY_MS = 60_000;
/** How long a request waits for a reload before it answers from the state in force (a slow database). */
export const LOAD_WAIT_MS = 2_000;
/** Test-space answers cached between refreshes; the cache is emptied when it grows past this. */
const TEST_CACHE_MAX = 10_000;

/**
 * Why a module answers or not: `on`; `killed` — its kill switch is on (a deliberate action); `unknown` — no
 * usable flag state (never loaded, or the last successful load started ≥ 60 s ago: the database or the flag
 * store is failing). Both of the last answer 503 MODULE_UNAVAILABLE, but only `killed` is deliberate: telemetry
 * counts `unknown` as a server error (ARC-09, ADR-0006).
 */
export type ModuleState = "on" | "killed" | "unknown";

/** `isEnabledStrict` could not tell: no usable flag state, or the test-space lookup was late or failed. */
export class FlagStateUnknown extends Error {
  constructor() {
    super("flag state unknown (feature-flags)");
    this.name = "FlagStateUnknown";
  }
}

/** The flag and kill-switch check of the API (CICD-06): one per process, wired in src/api.ts. */
export interface FlagRuntime {
  /** False while the module's kill switch is on (and before the state was ever loaded). */
  isModuleAvailable(module: string): Promise<boolean>;
  /** The module's state: `on`, `killed` (kill switch) or `unknown` (no usable flag state). */
  moduleState(module: string): Promise<ModuleState>;
  /** Is the flag on for this space? An unknown key is a programming error. */
  isEnabled(householdId: string, flag: string): Promise<boolean>;
  /**
   * `isEnabled` for a function where «off» is not a safe answer to «not known» (ENG-08@engine FR 16: the reading
   * engine): an unknown state throws `FlagStateUnknown` instead of answering `false`.
   */
  isEnabledStrict(householdId: string, flag: string): Promise<boolean>;
  /** The flags that are on for this space (only those: a client never learns of a hidden function). */
  enabledFlags(householdId: string): Promise<FlagKey[]>;
  /**
   * Is the flag on for everyone (rollout «all», and so is every flag it requires)? For functions used before
   * any space exists (sign-up and sign-in, ACC-01): with no space there is no test space or share to be in.
   */
  isEnabledForAll(flag: string): Promise<boolean>;
  /** Reloads the state now; waits at most LOAD_WAIT_MS and never fails (see `fresh`). */
  refresh(): Promise<void>;
  /** Has the state been loaded at least once? */
  readonly loaded: boolean;
  /** Is the state in force younger than KILL_SWITCH_MAX_DELAY_MS? (readiness) */
  readonly fresh: boolean;
}

export interface FlagRuntimeOptions {
  readonly now?: () => number;
  readonly refreshMs?: number;
  /**
   * Told once when reloads start failing (with the error's class only — never its message) and once when they
   * succeed again (`undefined`); not on every failed reload, so an outage does not flood the log.
   */
  readonly onReloadHealth?: (failure: string | undefined) => void;
}

/** The part of the flag catalogue the evaluation needs: which flags exist and which flag each one requires. */
export type FlagCatalogue = Readonly<
  Record<string, { readonly kind: string; readonly requires?: string; readonly onByDefault?: boolean }>
>;

/**
 * Evaluates a flag on a snapshot (also used by GET /v1/me/features). A flag that `requires` another (a
 * sub-function's flag requires its function's) is on only while that one is on too — the same rule the API
 * applies to a route's flags (routeFlags), so a sub-function is never listed while its function is hidden.
 */
export async function flagOn(
  snapshot: FlagSnapshot,
  flag: string,
  householdId: string,
  isTestHousehold: () => Promise<boolean>,
  catalogue: FlagCatalogue = FLAGS,
): Promise<boolean> {
  let key: string | undefined = flag;
  for (let depth = 0; key !== undefined; depth++) {
    if (!Object.hasOwn(catalogue, key)) throw new Error(`Unknown flag ${key} (feature-flags)`);
    if (depth > MAX_REQUIRES_DEPTH)
      throw new Error(`Flag ${flag}: «requires» chains too deep (feature-flags)`);
    const state = storedOrDefault(key, snapshot.rollouts.get(key), catalogue);
    if (!(await isOnFor(key, state, householdId, isTestHousehold))) return false;
    key = catalogue[key]!.requires;
  }
  return true;
}

/** Is the flag at rollout «all», and every flag it requires too? (No space: no test space or share.) */
export function flagOnForAll(
  snapshot: FlagSnapshot,
  flag: string,
  catalogue: FlagCatalogue = FLAGS,
): boolean {
  let key: string | undefined = flag;
  for (let depth = 0; key !== undefined; depth++) {
    if (!Object.hasOwn(catalogue, key)) throw new Error(`Unknown flag ${key} (feature-flags)`);
    if (depth > MAX_REQUIRES_DEPTH)
      throw new Error(`Flag ${flag}: «requires» chains too deep (feature-flags)`);
    if (storedOrDefault(key, snapshot.rollouts.get(key), catalogue).stage !== "all") return false;
    key = catalogue[key]!.requires;
  }
  return true;
}

export async function flagsOn(
  snapshot: FlagSnapshot,
  householdId: string,
  isTestHousehold: () => Promise<boolean>,
  catalogue: FlagCatalogue = FLAGS,
): Promise<FlagKey[]> {
  // One lookup at most, shared by every flag at «test» or «share».
  let test: Promise<boolean> | undefined;
  const once = () => (test ??= isTestHousehold());
  const on: FlagKey[] = [];
  for (const key of Object.keys(catalogue))
    if (await flagOn(snapshot, key, householdId, once, catalogue)) on.push(key as FlagKey);
  return on;
}

/** What the readiness probe of the api role says about the flags (ADR-0004). */
export type FlagsReadiness = "ok" | "flags-not-loaded" | "flags-stale";

/** Ready only on fresh state: never loaded → «flags-not-loaded»; loaded but 60 s old or more → «flags-stale». */
export function flagsReadiness(state: { readonly loaded: boolean; readonly fresh: boolean }): FlagsReadiness {
  if (state.fresh) return "ok";
  return state.loaded ? "flags-stale" : "flags-not-loaded";
}

/** The readiness check main.ts runs: a reload (bounded by LOAD_WAIT_MS) when the state is not fresh, then the decision. */
export async function checkFlagsReady(
  runtime: Pick<FlagRuntime, "loaded" | "fresh" | "refresh">,
): Promise<FlagsReadiness> {
  if (!runtime.fresh) await runtime.refresh();
  return flagsReadiness(runtime);
}

/**
 * The state is cached per process. Its age counts from the moment its load started (what it shows was true
 * then), so a slow load does not stretch the 15 s. The first request after `refreshMs` starts a reload (one at
 * a time) and waits for it at most LOAD_WAIT_MS; if the reload fails or is still running, the state in force
 * answers while it is younger than KILL_SWITCH_MAX_DELAY_MS. Without such state — never loaded, or the last
 * successful load started 60 s ago or more — every module answers «temporarily unavailable» and every flag
 * is off (an `onByDefault` one too: the default stands for «no stored state», not for «state not known»).
 */
export function createFlagRuntime(store: FlagStore, options: FlagRuntimeOptions = {}): FlagRuntime {
  const now = options.now ?? Date.now;
  const refreshMs = options.refreshMs ?? REFRESH_MS;
  if (refreshMs > KILL_SWITCH_MAX_DELAY_MS) throw new Error("refreshMs must not exceed 60 s (CICD-06 FR 3)");
  let snapshot: FlagSnapshot | undefined;
  /** When the load of `snapshot` started. */
  let loadedAt = Number.NEGATIVE_INFINITY;
  let inflight: Promise<void> | undefined;
  const testCache = new Map<string, Promise<boolean>>();
  let failing = false;
  const health = (failure: string | undefined) => {
    if ((failure !== undefined) === failing) return;
    failing = failure !== undefined;
    try {
      options.onReloadHealth?.(failure);
    } catch {
      // Reporting never changes the flag state.
    }
  };

  const reload = (): Promise<void> =>
    (inflight ??= (async () => {
      // Only one load runs at a time (inflight), so each finished load is the newest.
      const started = now();
      try {
        snapshot = await store.snapshot();
      } catch (error) {
        const name = error instanceof Error ? error.constructor.name || error.name : typeof error;
        health(/^[A-Za-z][A-Za-z0-9]{0,63}$/.test(name) ? name : "Error");
        throw error;
      }
      loadedAt = started;
      testCache.clear();
      health(undefined);
    })().finally(() => {
      inflight = undefined;
    }));

  const fresh = () => snapshot !== undefined && now() - loadedAt < KILL_SWITCH_MAX_DELAY_MS;

  const refresh = async (): Promise<void> => {
    const done = reload().catch(() => undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LOAD_WAIT_MS);
    });
    await Promise.race([done, waited]);
    clearTimeout(timer);
  };

  const current = async (): Promise<FlagSnapshot | undefined> => {
    if (now() - loadedAt >= refreshMs) await refresh();
    return fresh() ? snapshot : undefined;
  };

  /**
   * Is the space a test space? Asked only at «test» and «share» (outside the share). Bounded like a reload: an
   * answer that does not come within LOAD_WAIT_MS, or a lookup that fails, counts as «not a test space» for this
   * request (the function stays hidden — 404, not 500: fail closed) and is not remembered. `strict` — such an
   * answer throws `FlagStateUnknown` instead.
   */
  const isTest =
    (householdId: string, strict = false) =>
    async (): Promise<boolean> => {
      let cached = testCache.get(householdId);
      if (!cached) {
        if (testCache.size >= TEST_CACHE_MAX) testCache.clear();
        const lookup = store.isTestHousehold(householdId);
        testCache.set(householdId, lookup);
        lookup.catch(() => testCache.delete(householdId));
        cached = lookup;
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => {
          if (testCache.get(householdId) === cached) testCache.delete(householdId);
          resolve(undefined);
        }, LOAD_WAIT_MS);
      });
      const answer = await Promise.race([cached.catch(() => undefined), late]).finally(() =>
        clearTimeout(timer),
      );
      if (answer === undefined && strict) throw new FlagStateUnknown();
      return answer ?? false;
    };

  return {
    get loaded() {
      return snapshot !== undefined;
    },
    get fresh() {
      return fresh();
    },
    refresh,
    isModuleAvailable: async (module) => {
      const s = await current();
      return s !== undefined && !s.killed.has(module);
    },
    moduleState: async (module) => {
      const s = await current();
      if (s === undefined) return "unknown";
      return s.killed.has(module) ? "killed" : "on";
    },
    isEnabled: async (householdId, flag) => {
      if (!Object.hasOwn(FLAGS, flag)) throw new Error(`Unknown flag ${flag} (feature-flags)`);
      const s = await current();
      return s !== undefined && flagOn(s, flag, householdId, isTest(householdId));
    },
    isEnabledStrict: async (householdId, flag) => {
      if (!Object.hasOwn(FLAGS, flag)) throw new Error(`Unknown flag ${flag} (feature-flags)`);
      const s = await current();
      if (s === undefined) throw new FlagStateUnknown();
      return flagOn(s, flag, householdId, isTest(householdId, true));
    },
    enabledFlags: async (householdId) => {
      const s = await current();
      return s === undefined ? [] : flagsOn(s, householdId, isTest(householdId));
    },
    isEnabledForAll: async (flag) => {
      if (!Object.hasOwn(FLAGS, flag)) throw new Error(`Unknown flag ${flag} (feature-flags)`);
      const s = await current();
      return s !== undefined && flagOnForAll(s, flag);
    },
  };
}
