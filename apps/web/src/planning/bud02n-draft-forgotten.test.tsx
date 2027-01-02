import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { AuthApiProvider } from "../auth/api.ts";
import { endSession, markSignedIn } from "../auth/session.ts";
import { fakeApi, problem, resetAuthState } from "../auth/testing.tsx";
import { useClearData, useOpenEmptySpace } from "../settings/ClearData.tsx";
import {
  budgetDraftGeneration,
  budgetDraftOf,
  budgetDraftOwner,
  forgetBudgetDraft,
  keepBudgetDraft,
  type BudgetDraft,
} from "./budget/draft.ts";

/** BUD-02@PoC FR 2: when the unfinished budget must be gone from the tab's memory. All figures are synthetic. */
const OWNER = JSON.stringify(["a@example.test", "s-1"]);
const LIMITS = new Map([["c-1", "500.00"]]);
const NOTHING = { incomes: [], limits: new Map<string, string | null>() };
const DRAFT: BudgetDraft = {
  incomes: [],
  limits: LIMITS,
  prefill: NOTHING,
  removed: new Set(),
  kept: new Set(),
  currency: "EUR",
  month: "2026-11",
  baseTo: undefined,
  direct: true,
  view: "page",
  step: 0,
  method: "spending",
  opened: "spending",
  startId: null,
  chosen: new Map(),
  stash: null,
};
const SESSION = { status: 200, body: { email: "a@example.test", name: "Тест" } };
const SPACES = { status: 200, body: { spaces: [{ id: "s-1", name: "Дім", current: true, role: "owner" }] } };
const wrapperOf = (api: ReturnType<typeof fakeApi>) =>
  function Wrapper({ children }: { children: ReactNode }) {
    return <AuthApiProvider value={api.client}>{children}</AuthApiProvider>;
  };

beforeEach(() => {
  resetAuthState();
  forgetBudgetDraft();
  keepBudgetDraft(OWNER, DRAFT, budgetDraftGeneration());
  expect(budgetDraftOf(OWNER)).toBe(DRAFT);
});

describe("BUD-02@PoC FR 2, AC42: the unfinished budget is forgotten", () => {
  it("a screen that was open at the end of the session cannot put its amounts back", () => {
    const since = budgetDraftGeneration();
    act(() => endSession("signed-out"));
    keepBudgetDraft(OWNER, DRAFT, since);
    expect(budgetDraftOf(OWNER)).toBeNull();
  });

  it.each([
    ["the session", { "GET /v1/session": problem(500, "INTERNAL"), "GET /v1/spaces": SPACES }],
    ["the spaces", { "GET /v1/session": SESSION, "GET /v1/spaces": problem(500, "INTERNAL") }],
  ])("nobody owns a draft when %s cannot be read", async (_, handlers) => {
    expect(await budgetDraftOwner(fakeApi(handlers).client)).toBeNull();
  });

  it("the end of «Очистити всі дані» forgets it", () => {
    const { result } = renderHook(() => useOpenEmptySpace(), { wrapper: wrapperOf(fakeApi({})) });
    act(() => result.current());
    expect(budgetDraftOf(OWNER)).toBeNull();
  });

  it("an accepted clearing forgets it even when the person leaves «Налаштування» before the end", () => {
    const api = fakeApi({
      "GET /v1/space/clear-data": { status: 200, body: { state: "running", failed: false } },
    });
    const { result, unmount } = renderHook(() => useClearData(() => {}), { wrapper: wrapperOf(api) });
    act(() => result.current.started());
    unmount();
    expect(budgetDraftOf(OWNER)).toBeNull();
  });

  it("a new sign-in starts without it, also when this tab missed the end of the session", () => {
    markSignedIn();
    expect(budgetDraftOf(OWNER)).toBeNull();
  });
});
