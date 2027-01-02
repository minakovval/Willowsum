import type { ApiClient } from "@willowsum/api-contract";
import { Decimal } from "@willowsum/domain-kernel";
import { outcome } from "../../auth/api.ts";
import type { IncomeRow, Start, Wizard } from "./wizard.ts";

/**
 * BUD-02@PoC FR 2 (owner, 2027-01-01): the unfinished budget of «Створити бюджет» stays in this tab until sign-out,
 * the tab closes or reloads. It lives in this module's memory only: never in the address, browser storage or a log
 * (CMP-21@ds FR 6). One per user and space.
 */
type Amounts = ReadonlyMap<string, string | null>;
export interface Proposal {
  readonly incomes: readonly IncomeRow[];
  readonly limits: Amounts;
}
/** Amounts beside the proposal they were typed over: what differs from it is the person's. */
export interface Typed extends Proposal {
  readonly prefill: Proposal;
  readonly removed: ReadonlySet<string>;
  readonly kept: ReadonlySet<string>;
}
export interface BudgetDraft extends Typed {
  /** The budget currency, the month and the base the amounts were typed for. */
  readonly currency: string;
  readonly month: string;
  readonly baseTo: string | undefined;
  readonly direct: boolean;
  readonly view: "page" | "steps";
  readonly step: number;
  readonly method: "spending" | "zero";
  readonly opened: "spending" | "zero" | null;
  readonly startId: Start["start"] | null;
  /** The amounts of «Розподіл», by row key. */
  readonly chosen: Amounts;
  /** The page's amounts while «Почати з нуля» replaces them on the steps. */
  readonly stash: Typed | null;
}

const drafts = new Map<string, BudgetDraft>();
let generation = 0;

/** A screen keeps its draft only under the generation it opened in: a forgotten draft does not come back. */
export const budgetDraftGeneration = (): number => generation;
export const budgetDraftOf = (owner: string): BudgetDraft | null => drafts.get(owner) ?? null;

export function keepBudgetDraft(owner: string, draft: BudgetDraft | null, since: number): void {
  if (since !== generation) return;
  if (draft) drafts.set(owner, draft);
  else drafts.delete(owner);
}

/** The budget exists now (`owner`), or the session or the data of the space ended (no argument). */
export function forgetBudgetDraft(owner?: string): void {
  generation += 1;
  if (owner === undefined) drafts.clear();
  else drafts.delete(owner);
}

/** Who a draft belongs to: the signed-in user and the current space; null when either is unknown — nothing is kept. */
export async function budgetDraftOwner(api: ApiClient): Promise<string | null> {
  const [session, spaces] = await Promise.all([
    outcome(api.GET("/v1/session")),
    outcome(api.GET("/v1/spaces")),
  ]);
  if (!session.ok || !spaces.ok) return null;
  const space = spaces.data.spaces?.find((s) => s.current);
  return space && session.data.email ? JSON.stringify([session.data.email, space.id]) : null;
}

/** Whether a draft still fits what the server says now; amounts of another currency or month are never applied. */
export function draftFits(draft: BudgetDraft, wizard: Wizard, currency: string): boolean {
  if (draft.currency !== currency || draft.month !== wizard.today.slice(0, 7)) return false;
  if (draft.startId !== null && !wizard.starts.some((s) => s.start === draft.startId)) return false;
  const usesHistory = draft.view === "page" || draft.method === "spending" || draft.opened === "spending";
  return wizard.fromSpending.available || !usesHistory;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  !a || !b ? !a === !b : new Decimal(a).equals(b);

/**
 * The person's amounts over the fresh proposal: what they typed, added or took out stays, everything else is the fresh
 * one. A category that is gone (`present`) is dropped.
 */
export function overFresh(typed: Typed, fresh: Proposal, present: ReadonlySet<string>): Typed {
  const here = (id: string) => present.has(id);
  const limits = new Map([...fresh.limits].filter(([id]) => here(id)));
  for (const [id, amount] of typed.limits)
    if (here(id) && !same(amount, typed.prefill.limits.get(id))) limits.set(id, amount);
  const removed = new Set([...typed.removed].filter(here));
  for (const id of removed) limits.set(id, null);

  const before = new Map(typed.prefill.incomes.map((r) => [r.id, r.amount]));
  const now = new Map(typed.incomes.map((r) => [r.id, r.amount]));
  const own = new Map(
    typed.incomes.filter((r) => !before.has(r.id) || !same(r.amount, before.get(r.id))).map((r) => [r.id, r]),
  );
  const incomes = [
    ...fresh.incomes.filter((r) => !before.has(r.id) || now.has(r.id)).map((r) => own.get(r.id) ?? r),
    ...[...own.values()].filter((r) => !fresh.incomes.some((f) => f.id === r.id)),
  ].filter((r) => here(r.id));

  return { incomes, limits, prefill: fresh, removed, kept: new Set([...typed.kept].filter(here)) };
}
