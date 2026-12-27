import type { Readiness } from "./api.ts";

/**
 * IMP-08@main-flows FR 12, FR 13: why the server does not apply the batch, as the screens tell it. Every refusal code of
 * the API has an entry — a new code fails the typecheck here — so no screen says «можна застосовувати», and none opens
 * «Готово», over a refusal it does not know how to name.
 */
export type Refusal = Readiness["refusals"][number];
/** `accounts` — decided on «Рахунки»; the others are answered on «Перевірка». */
export type Blocker = "accounts" | "account" | "totals" | "rows";

export const REFUSAL_BLOCKER: {
  readonly [C in Refusal["code"]]: (r: Extract<Refusal, { code: C }>) => Blocker;
} = {
  // A file with no account yet (`missing`) is decided on «Рахунки»; a number or bank that differs is a question.
  "confirm-account": (r) => (r.files.some((f) => f.missing) ? "accounts" : "account"),
  "file-accounts": () => "accounts",
  clarifications: () => "rows",
  "review-rows": () => "rows",
  "engine-fields": () => "rows",
  flags: () => "totals",
};

const ORDER: readonly Blocker[] = ["accounts", "account", "totals", "rows"];

/** The refusal to tell first (the accounts before all: nothing else can be settled without them); null — none. */
export function blockerOf(refusals: readonly Refusal[]): { blocker: Blocker; refusal: Refusal } | null {
  const found = refusals.map((refusal) => {
    const of = REFUSAL_BLOCKER[refusal.code] as ((r: Refusal) => Blocker) | undefined;
    // A code of a newer server is still a refusal.
    return { blocker: of ? of(refusal) : ("rows" as const), refusal };
  });
  return found.sort((a, b) => ORDER.indexOf(a.blocker) - ORDER.indexOf(b.blocker))[0] ?? null;
}
