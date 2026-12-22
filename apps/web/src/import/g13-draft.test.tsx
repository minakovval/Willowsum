import { cleanup, render, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { I18nProvider } from "@willowsum/i18n";
import { DraftBanner } from "./DraftBanner.tsx";
import type { Draft } from "./draft.ts";
import { fakeApi, plain, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { draftPath, rememberStep, savedStep } from "./draft.ts";

/**
 * G13 (release-main-flows): the import draft on «Транзакції» — the banner «Продовжити імпорт», the entry «Додати дані з
 * файлів» and the empty state (IMP-01@main-flows FR 9, AC4; IMP-08@main-flows AC21, AC23; UX-09@main-flows AC1).
 * Every request of the page is answered; the server shows a draft to its author only, so the screen shows what it gets.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const ACC = "00000000-0000-4000-8000-000000000001";
const eur = (amount: string) => ({ amount, currency: "EUR" });
const total = (amount: string) => ({
  total: eur(amount),
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
});

const tx = {
  id: "00000000-0000-4000-8000-000000000101",
  accountId: ACC,
  amount: eur("-12.50"),
  type: "expense",
  date: "2026-10-30",
  counterparty: "Сільпо",
  description: null,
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
  recordedAt: "2026-10-30T09:14:00Z",
};

const list = (items: unknown[]): Reply => ({
  status: 200,
  body: {
    items,
    page: 1,
    pageSize: 25,
    count: items.length,
    from: items.length ? 1 : 0,
    to: items.length,
    summary: {
      currency: "EUR",
      income: total("0.00"),
      expense: total("-12.50"),
      difference: total("-12.50"),
    },
  },
});

const draftBody = (over: Record<string, unknown> = {}, batch: Record<string, unknown> = {}) => ({
  draft: {
    batch: {
      id: BATCH,
      name: null,
      state: "parsed",
      version: 3,
      createdAt: "2026-10-30T09:00:00Z",
      lastActionAt: "2026-10-30T09:14:00Z",
      applying: false,
      rollbackUntil: null,
      files: { accepted: 3, rejected: 0 },
      ...batch,
    },
    deleteAt: "2026-11-29T09:14:00Z",
    warnsOfDeletion: false,
    step: "files",
    ...over,
  },
});

type Over = Record<string, Reply | ((call: Call, url: URL) => Reply | Promise<Reply>)>;
function open(over: Over = {}, rows: unknown[] = [tx]) {
  const api = fakeApi({
    "GET /v1/transactions": list(rows),
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
    [`GET /v1/transactions/${tx.id}/category`]: {
      status: 200,
      body: { transactionId: tx.id, categoryId: null, source: "manual" },
    },
    "GET /v1/import/draft": { status: 200, body: { draft: null } },
    [`GET /v1/import/batches/${BATCH}`]: {
      status: 200,
      body: {
        ...draftBody().draft.batch,
        fileList: [
          { id: "f2", position: 2, fileName: "second.csv", status: "accepted" },
          { id: "f1", position: 1, fileName: "finances-2023-2025.xlsx", status: "accepted" },
        ],
      },
    },
    ...over,
  });
  renderAt("#/money/transactions", api.client);
  return api;
}
const opened = (api: ReturnType<typeof fakeApi>) =>
  api.calls.filter((c) => c.path === "/v1/import/draft/open");
const banner = async () =>
  (await screen.findByText(/Незавершений імпорт/)).closest<HTMLElement>('[role="status"]')!;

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

describe("G13: the draft banner «Продовжити імпорт»", () => {
  it("IMP-01@main-flows FR 9: with no draft there is no banner and the header entry is active", async () => {
    open();
    await screen.findByRole("link", { name: /Сільпо/ });
    expect(screen.queryByText(/Незавершений імпорт/)).toBeNull();
    expect(screen.getByRole("link", { name: "Додати дані з файлів" }).getAttribute("href")).toBe("#/import");
  });

  it("IMP-01@main-flows FR 9: a failed read of the draft shows no banner and does not break the page", async () => {
    open({ "GET /v1/import/draft": { status: 503, body: { code: "MODULE_UNAVAILABLE" } } });
    await screen.findByRole("link", { name: /Сільпо/ });
    expect(screen.queryByText(/Незавершений імпорт/)).toBeNull();
  });

  it("IMP-08@main-flows AC23, FIN-03@main-flows AC10, FLW-17@main-flows FR 3: with a draft the header entry is inactive with its hint and the banner opens the saved step", async () => {
    localStorage.setItem(`ws.import.step.${BATCH}`, "review");
    const api = open({
      "GET /v1/import/draft": { status: 200, body: draftBody({ step: "review" }) },
      "POST /v1/import/draft/open": { status: 200, body: { ...draftBody({ step: "review" }), matched: [] } },
    });
    const region = await banner();
    expect(region.textContent).toContain("Незавершений імпорт · крок «Перевірка»");
    // Board «Незавершений імпорт»: the first file's name and «і ще N файли».
    await waitFor(() =>
      expect(plain(region.textContent)).toContain("finances-2023-2025.xlsx і ще 2 файли · збережено"),
    );
    expect(region.textContent).toContain("Нічого ще не записано.");
    const entry = screen.getByRole("button", { name: "Додати дані з файлів" });
    expect(entry.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("link", { name: "Додати дані з файлів" })).toBeNull();
    fireEvent.click(within(region).getByRole("button", { name: "Продовжити імпорт" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/import/${BATCH}/review`));
    expect(opened(api)).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 2: the step is kept on this device: «Продовжити імпорт» opens the step the user was on, and a draft with no saved step opens «Файли»", async () => {
    rememberStep(BATCH, "review");
    expect(savedStep(BATCH)).toBe("review");
    expect(draftPath(BATCH)).toBe(`/import/${BATCH}/review`);
    rememberStep(BATCH, "rules");
    expect(savedStep(BATCH)).toBe("review");
    expect(draftPath("00000000-0000-4000-8000-0000000000b2")).toBe(
      "/import/00000000-0000-4000-8000-0000000000b2",
    );
  });

  it("IMP-08@main-flows AC22, FIN-03@main-flows AC11, IMP-08@main-flows AC16: the draft opens on the step the server kept, whatever this device remembers", async () => {
    localStorage.setItem(`ws.import.step.${BATCH}`, "accounts");
    const api = open({
      "GET /v1/import/draft": { status: 200, body: draftBody({ step: "categories" }) },
      "POST /v1/import/draft/open": {
        status: 200,
        body: { ...draftBody({ step: "categories" }), matched: false },
      },
    });
    const region = await banner();
    expect(region.textContent).toContain("крок «Категорії»");
    fireEvent.click(within(region).getByRole("button", { name: "Продовжити імпорт" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/import/${BATCH}/categories`));
    expect(opened(api)).toHaveLength(1);
    expect(savedStep(BATCH, "review")).toBe("review");
  });

  it("IMP-08@main-flows FR 2: when the device storage is off the draft still opens, at «Файли»", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("denied");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(() => rememberStep(BATCH, "review")).not.toThrow();
    expect(savedStep(BATCH)).toBe("files");
  });

  it("IMP-01@main-flows AC4: a draft not opened for 27 days says the day it is deleted", async () => {
    open({
      "GET /v1/import/draft": {
        status: 200,
        body: draftBody(
          { deleteAt: "2027-01-14T10:00:00Z", warnsOfDeletion: true },
          { lastActionAt: "2026-12-16T10:00:00Z" },
        ),
      },
    });
    const region = await banner();
    expect(plain(region.textContent)).toContain(
      "Чернетку буде видалено 14 січ. 2027 р., якщо її не відкрити.",
    );
  });

  it("IMP-01@main-flows FR 9: more than 3 days before the deletion the banner names no date", async () => {
    open({ "GET /v1/import/draft": { status: 200, body: draftBody() } });
    expect((await banner()).textContent).not.toContain("буде видалено");
  });

  it("IMP-01@main-flows FR 9: when the draft cannot be opened the banner says so and the action is back", async () => {
    const api = open({
      "GET /v1/import/draft": { status: 200, body: draftBody() },
      "POST /v1/import/draft/open": { status: 503, body: { code: "MODULE_UNAVAILABLE" } },
    });
    const region = await banner();
    fireEvent.click(within(region).getByRole("button", { name: "Продовжити імпорт" }));
    expect(await screen.findByText("Не вдалося відкрити чернетку. Спробуйте ще раз.")).toBeTruthy();
    expect(
      within(region).getByRole("button", { name: "Продовжити імпорт" }).getAttribute("aria-disabled"),
    ).not.toBe("true");
    expect(window.location.hash).toBe("#/money/transactions");
    expect(opened(api)).toHaveLength(1);
  });
});

describe("G13: «Транзакції» without transactions", () => {
  it("IMP-08@main-flows AC21: no transactions — one main action «Додати дані з файлів» and «Додати вручну» in the middle, no actions in the header, no account asked first", async () => {
    open({}, []);
    const empty = await screen.findByRole("region", { name: "Транзакцій ще немає" });
    expect(within(empty).getByRole("link", { name: "Додати дані з файлів" }).getAttribute("href")).toBe(
      "#/import",
    );
    expect(within(empty).getByRole("button", { name: "Додати вручну" })).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Додати дані з файлів" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Нова транзакція" })).toBeNull();
    expect(empty.textContent).toContain("CSV, XLSX, XLS · кілька файлів одразу");
  });

  it("IMP-08@main-flows AC23, FIN-03@main-flows AC10, FIN-03@main-flows AC11: an empty list with a draft keeps the inactive header entry with its hint (board «Незавершений імпорт»); the banner is the way in", async () => {
    open({ "GET /v1/import/draft": { status: 200, body: draftBody() } }, []);
    const empty = await screen.findByRole("region", { name: "Транзакцій ще немає" });
    await banner();
    const entry = screen.getByRole("button", { name: "Додати дані з файлів" });
    expect(entry.getAttribute("aria-disabled")).toBe("true");
    expect(within(empty).queryByRole("link", { name: "Додати дані з файлів" })).toBeNull();
    expect(within(empty).queryByRole("button", { name: "Додати вручну" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Додати дані з файлів" })).toBeNull();
  });

  it("IMP-01@main-flows FR 9, FIN-03@main-flows AC11: a one-file draft names the file alone; before the name is read the banner shows the number of files", async () => {
    open({
      "GET /v1/import/draft": { status: 200, body: draftBody({}, { files: { accepted: 1, rejected: 0 } }) },
      [`GET /v1/import/batches/${BATCH}`]: { status: 503, body: { code: "MODULE_UNAVAILABLE" } },
    });
    const region = await banner();
    expect(region.textContent).toContain("Файлів: 1 · збережено");
  });
});

describe("G13: texts", () => {
  it("IMP-01@main-flows FR 9: the banner reads in English", async () => {
    const api = fakeApi({
      "GET /v1/import/draft": {
        status: 200,
        body: draftBody({ deleteAt: "2027-01-14T10:00:00Z", warnsOfDeletion: true }),
      },
    });
    window.location.hash = "#/money/transactions";
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={api.client}>
          <DraftBanner
            draft={draftBody({ deleteAt: "2027-01-14T10:00:00Z", warnsOfDeletion: true }).draft as Draft}
            onGone={() => undefined}
          />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const region = (await screen.findByText(/Unfinished import/)).closest<HTMLElement>('[role="status"]')!;
    expect(region.textContent).toContain("Unfinished import · step “Files”");
    expect(region.textContent).toContain("Files: 3");
    expect(region.textContent).toContain("The draft will be deleted on");
    expect(within(region).getByRole("button", { name: "Continue import" })).toBeTruthy();
  });
});
