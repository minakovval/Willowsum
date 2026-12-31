import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { clearDeleted } from "./deleted.ts";

/**
 * DS-03@poc AC10, #1134: «Відмінити» in the toast after «Видалити» is reachable from the keyboard (Ctrl/Cmd+Z, F6),
 * the focus comes back, the toast is a status and no trap. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const TX = "00000000-0000-4000-8000-0000000000aa";
const DETAIL = `#/money/transactions/${TX}`;
const LIST = "#/money/transactions";
const UNTIL = "2026-12-04T10:01:00.000Z";

const row = {
  id: TX,
  accountId: ACC,
  amount: { amount: "-42.80", currency: "EUR" },
  type: "expense",
  date: "2026-11-02",
  counterparty: "Сільпо",
  description: "Продукти",
  status: "posted",
  source: "manual",
  hidden: false,
  split: null,
  transfer: null,
  mergedInto: null,
  mergedDuplicates: [],
  note: null,
  tags: [],
  review: null,
  version: 1,
  recordedAt: "2026-11-02T09:14:00Z",
};
const none = {
  total: null,
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
};
const ACCOUNT = {
  id: ACC,
  kind: "current",
  group: "cash",
  name: "Поточний",
  institution: null,
  number: { last4: "4417", masked: "••4417" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: { total: { amount: "1.00", currency: "EUR" }, approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
  loan: null,
};

type Handlers = Record<string, Reply | ((...a: never[]) => Reply | Promise<Reply>)>;
function handlers(over: Handlers = {}): Handlers {
  return {
    "GET /v1/transactions": (_c: unknown, url: URL) => {
      const empty = (url.searchParams.get("filter") ?? "") !== "";
      const items = empty ? [] : [row];
      return {
        status: 200,
        body: {
          items,
          page: 1,
          pageSize: 25,
          count: items.length,
          from: items.length,
          to: items.length,
          summary: { income: none, expense: none, difference: none },
        },
      };
    },
    [`GET /v1/transactions/${TX}`]: { status: 200, body: row },
    [`GET /v1/transactions/${TX}/category`]: {
      status: 200,
      body: { transactionId: TX, categoryId: null, source: "manual" },
    },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    [`GET /v1/accounts/${ACC}`]: { status: 200, body: ACCOUNT },
    "GET /v1/accounts": { status: 200, body: { items: [ACCOUNT], nextCursor: null } },
    "GET /v1/duplicate-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
    [`DELETE /v1/transactions/${TX}`]: { status: 200, body: { deleted: true, restorableUntil: UNTIL } },
    [`POST /v1/transactions/${TX}/restore`]: { status: 200, body: row },
    ...over,
  } as Handlers;
}

function open(h: Handlers, hash = DETAIL) {
  const api = fakeApi(h as never);
  renderAt(hash, api.client);
  return api;
}
/** The toast: the one status region that holds the given text. */
const toastWith = async (text: string) =>
  (await screen.findByText(text, { exact: false })).closest<HTMLElement>("[role=status]")!;
const calls = (api: ReturnType<typeof open>, method: string) => api.calls.filter((c) => c.method === method);

async function deleteIt() {
  await screen.findByRole("heading", { level: 1, name: "Сільпо" });
  await act(async () => screen.getByRole("button", { name: "Ще дії" }).click());
  const item = within(screen.getByRole("menu", { name: "Ще дії" }))
    .getAllByRole("menuitem")
    .find((i) => i.textContent?.includes("Видалити"))!;
  await act(async () => item.click());
}
const confirmDelete = () =>
  act(async () =>
    within(screen.getByRole("alertdialog", { name: /^Видалити\s«Сільпо»,\s−42,80\s€\sвід\s2\sлистопада\?$/ }))
      .getByRole("button", { name: "Видалити транзакцію" })
      .click(),
  );

beforeEach(() => {
  // The year is written only for a date of another year, so the tests run on a fixed day of 2026.
  vi.setSystemTime(new Date("2026-12-04T10:00:00Z"));
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  clearDeleted();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function deletedWithFocusOn() {
  open(handlers());
  await deleteIt();
  await confirmDelete();
  await waitFor(() => expect(window.location.hash).toBe(LIST));
  const toast = await toastWith("Транзакцію видалено");
  const anchor = await screen.findByRole("link", { name: /^Сільпо,/ });
  anchor.focus();
  return { toast, anchor };
}
const key = (init: KeyboardEventInit, target: Element = document.body) =>
  act(async () => {
    target.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
  });

describe("DS-03@poc AC10: «Відмінити» from the keyboard (#1134)", () => {
  it("DS-03@poc AC10: Ctrl+Z (or Cmd+Z) while the toast is shown presses «Відмінити»; the action announces its shortcut", async () => {
    const api = open(handlers());
    await deleteIt();
    await confirmDelete();
    const toast = await toastWith("Транзакцію видалено");
    expect(within(toast).getByRole("button", { name: "Відмінити" }).getAttribute("aria-keyshortcuts")).toBe(
      "Control+Z Meta+Z",
    );
    await key({ key: "z", ctrlKey: true });
    await waitFor(() =>
      expect(calls(api, "POST").map((c) => c.path)).toEqual([`/v1/transactions/${TX}/restore`]),
    );
    expect(await toastWith("Транзакцію повернуто")).toBeTruthy();
    // Gone toast: the shortcut does nothing more.
    await key({ key: "z", metaKey: true });
    expect(calls(api, "POST")).toHaveLength(1);
  });

  it("DS-03@poc AC10: Ctrl+Z inside a text field is left to the field and does not undo the delete", async () => {
    const api = open(handlers());
    await deleteIt();
    await confirmDelete();
    await toastWith("Транзакцію видалено");
    const box = screen.getByRole("searchbox");
    box.focus();
    await key({ key: "z", ctrlKey: true }, box);
    expect(calls(api, "POST")).toEqual([]);
    expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
  });

  it.each([
    ["textarea", () => document.createElement("textarea")],
    ["select", () => document.createElement("select")],
    [
      "contenteditable",
      () => {
        const d = document.createElement("div");
        d.setAttribute("contenteditable", "true");
        // jsdom does not compute isContentEditable from the attribute.
        Object.defineProperty(d, "isContentEditable", { value: true });
        return d;
      },
    ],
  ])("DS-03@poc AC10: Ctrl+Z in a %s is left to the field and does not undo the delete", async (_n, make) => {
    const api = open(handlers());
    await deleteIt();
    await confirmDelete();
    await toastWith("Транзакцію видалено");
    const el = make();
    document.body.append(el);
    await key({ key: "z", ctrlKey: true }, el);
    await key({ key: "z", metaKey: true }, el);
    el.remove();
    expect(calls(api, "POST")).toEqual([]);
    expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
  });

  it.each(["dialog", "alertdialog"])(
    "DS-03@poc AC10: Ctrl+Z inside a [role=%s] is left to the dialog and does not undo the delete",
    async (role) => {
      const api = open(handlers());
      await deleteIt();
      await confirmDelete();
      await toastWith("Транзакцію видалено");
      const dlg = document.createElement("div");
      dlg.setAttribute("role", role);
      const inner = document.createElement("button");
      dlg.append(inner);
      document.body.append(dlg);
      await key({ key: "z", ctrlKey: true }, inner);
      dlg.remove();
      expect(calls(api, "POST")).toEqual([]);
      expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
    },
  );

  it("DS-03@poc AC10: a held Ctrl+Z (e.repeat) does not undo; the first press does", async () => {
    const api = open(handlers());
    await deleteIt();
    await confirmDelete();
    await toastWith("Транзакцію видалено");
    await key({ key: "z", ctrlKey: true, repeat: true });
    expect(calls(api, "POST")).toEqual([]);
    await key({ key: "z", ctrlKey: true });
    await waitFor(() => expect(calls(api, "POST")).toHaveLength(1));
  });

  it("DS-03@poc AC10: a second F6 with the focus already in the toast is left to the browser (no preventDefault)", async () => {
    const { anchor } = await deletedWithFocusOn();
    const first = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
    await act(async () => void anchor.dispatchEvent(first));
    expect(first.defaultPrevented).toBe(true);
    const action = screen.getByRole("button", { name: "Відмінити" });
    expect(document.activeElement).toBe(action);
    const second = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
    await act(async () => void action.dispatchEvent(second));
    expect(second.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(action);
  });

  it("DS-03@poc AC10: F6 moves the focus to «Відмінити»; Esc closes the toast and the focus goes back where it was", async () => {
    const { anchor } = await deletedWithFocusOn();
    await key({ key: "F6" }, anchor);
    const action = screen.getByRole("button", { name: "Відмінити" });
    expect(document.activeElement).toBe(action);
    fireEvent.keyDown(action, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull());
    expect(document.activeElement).toBe(anchor);
  });

  it("DS-03@poc AC10: after «Відмінити» pressed with the focus on the toast the focus goes back to the previous control", async () => {
    await deletedWithFocusOn();
    // The list reloads after the restore, so its controls are replaced; the page heading stays.
    const box = screen.getByRole("heading", { level: 1 });
    box.tabIndex = -1;
    box.focus();
    await key({ key: "F6" }, box);
    await act(async () => screen.getByRole("button", { name: "Відмінити" }).click());
    await waitFor(() => expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull());
    expect(document.activeElement).toBe(box);
  });

  it("DS-03@poc AC10: no keyboard trap: the toast has no positive tabindex, F6 pauses the 10 s timer only while the focus is on it, and after the focus leaves and the timer ends the focus stays where it is", async () => {
    const { toast, anchor } = await deletedWithFocusOn();
    expect(toast.querySelectorAll("[tabindex]:not([tabindex='0']):not([tabindex='-1'])")).toHaveLength(0);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      await key({ key: "F6" }, anchor);
      const action = screen.getByRole("button", { name: "Відмінити" });
      await act(async () => vi.advanceTimersByTime(60_000));
      expect(screen.queryByRole("button", { name: "Відмінити" })).toBeTruthy(); // paused by focus (WCAG 2.2.1)
      await act(async () => action.blur());
      anchor.focus();
      await act(async () => vi.advanceTimersByTime(10_001));
      expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
      expect(document.activeElement).toBe(anchor);
    } finally {
      vi.useRealTimers();
    }
  });

  it("DS-03@poc AC10: the toast is announced as a status (a polite live region), not an alert, and does not take the focus when it appears", async () => {
    const { toast, anchor } = await deletedWithFocusOn();
    expect(toast.getAttribute("role")).toBe("status");
    expect(toast.closest("[role=alert]")).toBeNull();
    expect(document.activeElement).toBe(anchor);
  });

  it("DS-03@poc AC10: when the previous control is gone the focus goes to the page heading after Esc", async () => {
    const { anchor } = await deletedWithFocusOn();
    await key({ key: "F6" }, anchor);
    anchor.remove();
    fireEvent.keyDown(screen.getByRole("button", { name: "Відмінити" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull());
    expect(document.activeElement?.tagName).toBe("H1");
  });
});
