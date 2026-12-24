import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * «Скасувати імпорт» on the draft banner of «Транзакції» (IMP-01@main-flows FR 7, IMP-08@main-flows AC23; owner,
 * 2026-12-22). Every request of the page is answered; synthetic data only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const DELETE = `DELETE /v1/import/batches/${BATCH}`;
const zero = { amount: "0.00", currency: "EUR" };
const total = {
  total: zero,
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
};
const emptyList: Reply = {
  status: 200,
  body: {
    items: [],
    page: 1,
    pageSize: 25,
    count: 0,
    from: 0,
    to: 0,
    summary: { currency: "EUR", income: total, expense: total, difference: total },
  },
};
const batch = {
  id: BATCH,
  name: null,
  state: "parsed",
  version: 3,
  createdAt: "2026-10-30T09:00:00Z",
  lastActionAt: "2026-10-30T09:14:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
};
const draft: Reply = {
  status: 200,
  body: { draft: { batch, deleteAt: "2026-11-29T09:14:00Z", warnsOfDeletion: false, step: "files" } },
};
const none: Reply = { status: 200, body: { draft: null } };
/** The server's real answer (`deleteImportBatchRoute`): 200 with a body, not 204. */
const deleted: Reply = { status: 200, body: { deleted: true } };
const problem = (status: number, code: string): Reply => ({
  status,
  body: { type: "about:blank", title: code, status, code },
});

const opened: Reply = {
  status: 200,
  body: {
    ...batch,
    fileList: [{ id: "f1", position: 1, fileName: "synthetic.csv", status: "accepted" }],
  },
};

/** `drafts` answers the reads of the draft in order; the last one repeats. */
function open(
  remove: Reply | ((call: Call) => Reply | Promise<Reply>),
  drafts: Reply[] = [draft, none],
  /** The batch as it is read after the banner's first read (by default unchanged). */
  later?: Reply,
) {
  let read = 0;
  let batchReads = 0;
  const api = fakeApi({
    "GET /v1/transactions": emptyList,
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
    "GET /v1/import/batches": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/import/draft": () => drafts[Math.min(read++, drafts.length - 1)]!,
    [`GET /v1/import/batches/${BATCH}`]: () => (batchReads++ > 0 && later ? later : opened),
    [DELETE]: remove,
  });
  renderAt("#/money/transactions", api.client);
  return api;
}
const sent = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method === "DELETE");
const banner = () => screen.queryByText(/Незавершений імпорт ·/);
const trigger = async () => {
  await screen.findByText(/synthetic\.csv · збережено/);
  return screen.getByRole("button", { name: "Скасувати імпорт" });
};
const press = async () => {
  const button = await trigger();
  button.focus();
  fireEvent.click(button);
  return screen.findByRole("alertdialog", { name: "Скасувати незавершений імпорт?" });
};
const confirm = (dialog: HTMLElement) =>
  fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
const entry = () => screen.findByRole("link", { name: "Додати дані з файлів" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  resetAuthState();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("«Скасувати імпорт» on the draft banner", () => {
  it("IMP-01@main-flows FR 7: the press only asks; the dialog names the files and what is deleted, and focus is on the safe button", async () => {
    const api = open(deleted);
    const dialog = await press();
    expect(dialog.textContent).toContain("synthetic.csv і все, що ви вже обрали");
    expect(dialog.textContent).toContain("У транзакції нічого не записано");
    expect(dialog.textContent).toContain("Відновити видалене не можна");
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Лишити чернетку" }));
    expect(sent(api)).toHaveLength(0);
  });

  it("IMP-01@main-flows FR 7: «Лишити чернетку» and Esc delete nothing and give focus back to the banner's button", async () => {
    const api = open(deleted);
    let dialog = await press();
    fireEvent.click(within(dialog).getByRole("button", { name: "Лишити чернетку" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Скасувати імпорт" }));
    dialog = await press();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(sent(api)).toHaveLength(0);
    expect(banner()).not.toBeNull();
  });

  it("IMP-08@main-flows AC23: after a confirmed cancel the banner is gone and the entry is active, without a reload, with focus on it", async () => {
    const api = open(deleted);
    confirm(await press());
    const link = await entry();
    expect(link.getAttribute("href")).toBe("#/import");
    expect(banner()).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(link));
    expect(sent(api)).toHaveLength(1);
    // The success needs no second look: the draft is read at opening and once for the page.
    expect(api.calls.filter((c) => c.path === "/v1/import/draft")).toHaveLength(2);
    expect(screen.queryByText("Імпорт не скасовано")).toBeNull();
  });

  it("IMP-01@main-flows FR 7: two presses of the confirmation send one request", async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const api = open(() => new Promise<Reply>((resolve) => (answer = resolve)));
    const dialog = await press();
    const button = within(dialog).getByRole("button", { name: "Скасувати імпорт" });
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(sent(api)).toHaveLength(1));
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасовуємо…" }));
    await act(async () => answer(deleted));
    await entry();
    expect(sent(api)).toHaveLength(1);
  });

  it.each([
    ["the server fails", problem(503, "MODULE_UNAVAILABLE"), [draft]],
    ["the draft cannot be read again", problem(503, "MODULE_UNAVAILABLE"), [draft, problem(503, "X")]],
    ["the refusal leaves the draft", problem(409, "BATCH_STATE_CONFLICT"), [draft]],
  ])(
    "IMP-01@main-flows FR 7: when %s the banner stays and the dialog shows the error",
    async (_, reply, drafts) => {
      open(reply, drafts);
      const dialog = await press();
      confirm(dialog);
      const alert = await within(dialog).findByRole("alert");
      expect(alert.textContent).toContain("Помилка: не вдалося скасувати імпорт");
      expect(banner()).not.toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "Лишити чернетку" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
      expect(within(await screen.findByRole("alertdialog")).queryByRole("alert")).toBeNull();
    },
  );

  it.each([
    ["applied elsewhere", problem(409, "BATCH_STATE_CONFLICT"), "Імпорт не скасовано"],
    ["deleted elsewhere", problem(404, "NOT_FOUND"), "Незавершеного імпорту вже немає"],
  ])(
    "IMP-01@main-flows FR 7: a draft %s is read again, and no success is claimed",
    async (_, reply, title) => {
      const api = open(reply);
      confirm(await press());
      expect(await screen.findByText(title)).toBeTruthy();
      await waitFor(() => expect(banner()).toBeNull());
      expect(screen.queryByRole("alertdialog")).toBeNull();
      await entry();
      // Applied: the other window wrote transactions, so the list is read again.
      if (title === "Імпорт не скасовано")
        await waitFor(() =>
          expect(api.calls.filter((c) => c.path === "/v1/transactions").length).toBeGreaterThan(1),
        );
      else await waitFor(async () => expect(document.activeElement).toBe(await entry()));
      fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
      expect(screen.queryByText(title)).toBeNull();
    },
  );

  it("IMP-01@main-flows FR 7: a failed reply for a draft this press did delete removes the banner without an error", async () => {
    open(problem(500, "INTERNAL"), [draft, none], problem(404, "NOT_FOUND"));
    confirm(await press());
    await entry();
    await waitFor(() => expect(banner()).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Незавершеного імпорту вже немає")).toBeNull();
  });

  it("IMP-01@main-flows FR 7: a failed reply for a draft applied elsewhere says so and reads the list again", async () => {
    const applied: Reply = { status: 200, body: { ...batch, state: "applied", fileList: [] } };
    const api = open(problem(503, "MODULE_UNAVAILABLE"), [draft, none], applied);
    confirm(await press());
    expect(await screen.findByText("Імпорт не скасовано")).toBeTruthy();
    await waitFor(() =>
      expect(api.calls.filter((c) => c.path === "/v1/transactions").length).toBeGreaterThan(1),
    );
  });

  it("IMP-01@main-flows FR 7: a retry that finds this window's own deletion does not blame another window", async () => {
    let presses = 0;
    open(
      () => (presses++ === 0 ? problem(500, "INTERNAL") : problem(404, "NOT_FOUND")),
      [draft, problem(503, "X"), none],
    );
    const dialog = await press();
    confirm(dialog);
    await within(dialog).findByRole("alert");
    confirm(dialog);
    await entry();
    expect(screen.queryByText("Незавершеного імпорту вже немає")).toBeNull();
  });

  it("IMP-01@main-flows FR 7: with no clear answer and an unreadable batch the dialog keeps the error", async () => {
    open(problem(500, "INTERNAL"), [draft, none], problem(503, "X"));
    const dialog = await press();
    confirm(dialog);
    await within(dialog).findByRole("alert");
    expect(banner()).not.toBeNull();
  });

  it("IMP-01@main-flows FR 7: a failed reply for a draft closed elsewhere does not say it was applied", async () => {
    const closed: Reply = { status: 200, body: { ...batch, state: "cancelled", fileList: [] } };
    open(problem(500, "INTERNAL"), [draft, none], closed);
    confirm(await press());
    expect(await screen.findByText("Незавершеного імпорту вже немає")).toBeTruthy();
    expect(screen.queryByText("Імпорт не скасовано")).toBeNull();
  });

  it("IMP-01@main-flows FR 7: a clear «not found» stays «deleted elsewhere» after a retry", async () => {
    open(problem(404, "NOT_FOUND"), [draft, problem(503, "X"), none]);
    const dialog = await press();
    confirm(dialog);
    await within(dialog).findByRole("alert");
    confirm(dialog);
    expect(await screen.findByText("Незавершеного імпорту вже немає")).toBeTruthy();
  });
});
