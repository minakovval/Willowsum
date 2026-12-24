import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * main-flows PR 11: «Історія імпорту» — «Скасувати імпорт», «Імпорт скасовано», the 30-day limit and the count of the
 * import's transactions (IMP-01 FR 5, FLW-10 AC4, AC5, BUD-21 AC2). Synthetic records only.
 */
const BATCH = "00000000-0000-4000-8000-000000000201";
const FILE = "00000000-0000-4000-8000-000000000301";
const AT = "#/money/transactions/import";
/** The clock is fixed once (BUD-21@main-flows AC2: imported 11 Dec 2026, cancellable until 10 Jan 2027). */
const NOW = Date.parse("2026-12-13T12:00:00Z");
const APPLIED = "2026-12-11T12:00:00Z";
const UNTIL = "2027-01-10T12:00:00Z";

const record = (
  id: string,
  fileId: string,
  name: string,
  over: Record<string, unknown> = {},
  errorRows = 0,
) => ({
  batch: { id, name: null, state: "applied", rollbackUntil: UNTIL },
  appliedAt: APPLIED,
  author: "you",
  counts: { import: 80, failed: 0 },
  createdAccounts: [],
  createdCategories: [],
  transactions: 80,
  files: [
    {
      fileId,
      fileName: name,
      accountId: null,
      recipe: null,
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: "agrees",
      errorRows,
    },
  ],
  ...over,
});

const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};
const rollbackCounts = (): Reply => ({
  status: 200,
  body: {
    batch: { id: BATCH },
    rollback: {
      transactions: 37,
      changed: 0,
      transfers: 0,
      skippedLater: 0,
      pairs: 0,
      removal: { keepChanged: SIDE, all: SIDE },
    },
  },
});

function api(items: unknown[]) {
  return fakeApi({
    "GET /v1/import/history": { status: 200, body: { items, nextCursor: null } },
    [`GET /v1/import/batches/${BATCH}/rollback`]: () => rollbackCounts(),
  });
}

async function expand() {
  const toggle = await screen.findByRole("button", { name: /^Подробиці імпорту від / });
  fireEvent.click(toggle);
  return document.getElementById(toggle.getAttribute("aria-controls")!)!;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("main-flows PR 11 — the history of imports", () => {
  it("IMP-01@main-flows FR 5: a cancelled import is «Імпорт скасовано» in the history, not «Відкочено»", async () => {
    renderAt(
      AT,
      api([
        record(BATCH, FILE, "back.csv", {
          batch: { id: BATCH, name: null, state: "rolled-back", rollbackUntil: null },
        }),
      ]).client,
    );
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    expect(within(table).getAllByText("Імпорт скасовано").length).toBeGreaterThan(0);
    expect(screen.queryByText("Відкочено")).toBeNull();
  });

  it("FLW-10@main-flows AC4: «Скасувати імпорт» in the history opens the dialog «що зникне / що лишиться» with the date of the import", async () => {
    renderAt(AT, api([record(BATCH, FILE, "mono.csv")]).client);
    const detail = await expand();
    fireEvent.click(within(detail).getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/^Скасувати імпорт від 11 груд\. 2026/)).toBeTruthy();
    expect(await within(dialog).findByText("Що зникне")).toBeTruthy();
    expect(within(dialog).getByText("Що лишиться")).toBeTruthy();
  });

  it("FLW-10@main-flows AC5, FLW-10@import AC5: an import applied 31 days ago (the older slice says 8) has no «Скасувати імпорт» and says «Строк скасування минув.»", async () => {
    renderAt(
      AT,
      api([
        record(BATCH, FILE, "old.csv", {
          appliedAt: "2026-11-12T12:00:00Z",
          batch: { id: BATCH, name: null, state: "applied", rollbackUntil: "2026-12-12T12:00:00Z" },
        }),
      ]).client,
    );
    await expand();
    expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
    expect(screen.getByText("Строк скасування минув.")).toBeTruthy();
  });

  it("BUD-21@main-flows AC2: a spreadsheet import is in the list with its number of transactions and «Скасувати імпорт» with the last day", async () => {
    renderAt(AT, api([record(BATCH, FILE, "my-table.xlsx", { transactions: 37 })]).client);
    const detail = await expand();
    const row = within(detail).getByText("Транзакцій в імпорті").closest("div")!;
    expect(within(row).getByText("37")).toBeTruthy();
    expect(within(detail).getByRole("button", { name: "Скасувати імпорт" })).toBeTruthy();
    expect(within(detail).getByText(/^Імпорт можна скасувати до 10 січ\. 2027/)).toBeTruthy();
  });
});
