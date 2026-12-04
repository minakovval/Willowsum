import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { SESSION_END_KEY, SIGNED_IN_KEY } from "./session.ts";
import { fakeApi, renderAt, resetAuthState, TEST_SPACE, type Reply } from "./testing.tsx";
import { resetTracked, setTracked, useTracked, type BulkReport } from "../transactions/bulk.ts";
import { announceDeleted, clearDeleted, useDeleted } from "../transactions/deleted.ts";
import { resetReviewCount, setReviewCount, useReviewCount } from "../transactions/reviewCount.ts";

/**
 * ACC-04@PoC AC3, FR 3 (security review of #1137): after «Вийти» — in this tab or in another tab of the browser — the
 * client keeps nothing of the ended session's financial data that the next account signing in on this browser would
 * see: the «До розбору» count, the pending «Відмінити» of a deleted transaction and the report of a bulk action
 * (counts, skipped records, «Відмінити»). A bulk action keeps only its id, so the next session reads it again: the
 * same account sees its result (EC «результат видно після входу»), another one gets 404 and nothing.
 */
const SESSION_OK: Reply = { status: 200, body: { name: "Олена", email: "olena@example.com" } };
const SIGNED_OUT: Reply = { status: 200, body: { status: "signed-out" } };
const REPORT = { id: "b1", status: "done", count: 12, changed: 9 } as unknown as BulkReport;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const sidebar = () => screen.getByRole("navigation", { name: "Основна навігація" });

function seedSession() {
  setReviewCount(7);
  announceDeleted("t1", { restorableUntil: "2099-01-01T00:00:00Z" });
  setTracked({ id: "b1", label: "Подарунки", report: REPORT });
}

function expectForgotten() {
  expect(renderHook(() => useReviewCount(false)).result.current).toBeNull();
  expect(renderHook(() => useDeleted()).result.current).toBeNull();
  expect(renderHook(() => useTracked()).result.current?.report ?? null).toBeNull();
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetReviewCount();
  clearDeleted();
  resetTracked();
  localStorage.setItem(SIGNED_IN_KEY, "1");
});

describe("ACC-04@PoC sign-out keeps no data of the ended session (security review #1137)", () => {
  it("ACC-04@PoC AC3: after «Вийти» this tab keeps no review count, pending undo or bulk-action report", async () => {
    const { client } = fakeApi({ "GET /v1/session": SESSION_OK, "DELETE /v1/session": SIGNED_OUT });
    renderAt("#/planning/budget", client);
    await waitFor(() => within(sidebar()).getByText(TEST_SPACE.name));
    seedSession();
    act(() =>
      within(sidebar())
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    act(() => screen.getByRole("menuitem", { name: "Вийти" }).click());
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expectForgotten();
  });

  it("ACC-04@PoC FR 3: a sign-out in another tab makes this tab forget the review count, pending undo and bulk-action report", async () => {
    const { client } = fakeApi({ "GET /v1/session": SESSION_OK });
    renderAt("#/planning/budget", client);
    await waitFor(() => within(sidebar()).getByText(TEST_SPACE.name));
    seedSession();
    const newValue = JSON.stringify({ reason: "signed-out", at: Date.now() });
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key: SESSION_END_KEY, newValue }));
    });
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expectForgotten();
  });

  it("ACC-04@PoC FR 3: a forged storage event with an unknown reason ends nothing", async () => {
    const { client } = fakeApi({ "GET /v1/session": SESSION_OK });
    renderAt("#/planning/budget", client);
    await waitFor(() => within(sidebar()).getByText(TEST_SPACE.name));
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: SESSION_END_KEY, newValue: '{"reason":"<img src=x>"}' }),
      );
    });
    expect(heading()).not.toBe("Вхід");
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBe("1");
  });
});
