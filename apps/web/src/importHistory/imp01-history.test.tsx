import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { formatDate, formatDateTime, I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { CHILDREN } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { ImportPage } from "../importTemplates/TemplatesPage.tsx";

/**
 * IMP-01@poc FR 9 (wave 2, row 140): S-163 «Імпорт · вкладка "Історія"» on `GET /v1/import/history`, `GET /v1/accounts`
 * and `GET /v1/import/recipes`; the original by `POST …/files/{fileId}/link`. Synthetic records only.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "importHistory.css"), "utf8");
const ACC = "00000000-0000-4000-8000-000000000001";
const RECIPE = "00000000-0000-4000-8000-000000000101";
const BATCH = "00000000-0000-4000-8000-000000000201";
const FILE_A = "00000000-0000-4000-8000-000000000301";
const FILE_B = "00000000-0000-4000-8000-000000000302";
const HISTORY_AT = "#/money/transactions/import";

const record = (over: Record<string, unknown> = {}) => ({
  batch: { id: BATCH, name: null, state: "applied", rollbackUntil: "2026-11-10T09:00:00Z" },
  appliedAt: "2026-11-03T09:14:00Z",
  author: "you",
  counts: { import: 128, duplicate: 3, "already-imported": 2, excluded: 4, zero: 1, failed: 0, files: 2 },
  createdAccounts: [],
  createdCategories: [],
  transactions: 128,
  files: [
    {
      fileId: FILE_A,
      fileName: "mono_zhovten.csv",
      accountId: ACC,
      recipe: null,
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: "agrees",
      errorRows: 0,
    },
    {
      fileId: FILE_B,
      fileName: "raiffeisen_q3.xlsx",
      accountId: ACC,
      recipe: { id: RECIPE, version: 3 },
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: "mismatch-kept",
      errorRows: 0,
    },
  ],
  ...over,
});

function api(items: unknown[] | Reply, extra: Record<string, Reply | (() => Reply)> = {}) {
  return fakeApi({
    "GET /v1/import/history": Array.isArray(items)
      ? { status: 200, body: { items, nextCursor: null } }
      : items,
    "GET /v1/accounts": {
      status: 200,
      body: { items: [{ id: ACC, name: "Картка ··4417", status: "closed" }], nextCursor: null },
    },
    "GET /v1/import/recipes": {
      status: 200,
      body: { items: [{ id: RECIPE, name: "Raiffeisen · виписка XLSX" }], nextCursor: null },
    },
    ...extra,
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
});

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-01@poc FR 9 — the record of a batch in the history", () => {
  it("IMP-01@poc FR 9: the table columns are Дата, Файл, Рахунок, Імпортовано, Пропущено, Дублі, Помилки, Стан звірки, in that order", async () => {
    renderAt(HISTORY_AT, api([record()]).client);
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual([
      "Дата",
      "Файл",
      "Рахунок",
      "Імпортовано",
      "Пропущено",
      "Дублі",
      "Помилки",
      "Стан звірки",
    ]);
  });

  it("IMP-01@poc FR 9: a row holds the date, each file with its account, the counts and each file's reconciliation state", async () => {
    renderAt(HISTORY_AT, api([record()]).client);
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    const row = within(table).getAllByRole("row")[1]!;
    const cells = within(row).getAllByRole("cell");
    expect(cells).toHaveLength(8);
    expect(cells[0]!.textContent).toMatch(/2026/);
    expect(cells[1]!.textContent).toContain("mono_zhovten.csv");
    expect(cells[1]!.textContent).toContain("raiffeisen_q3.xlsx");
    // The account of a closed account is still named.
    expect(within(cells[2]!).getAllByText("Картка ··4417")).toHaveLength(2);
    expect(cells.slice(3, 7).map((c) => c.textContent)).toEqual(["128", "5", "5", "0"]);
    expect(within(cells[7]!).getByText("Залишок збігається")).toBeTruthy();
    expect(within(cells[7]!).getByText("Розбіжність, залишок без змін")).toBeTruthy();
  });

  it.each([
    ["2026-11-03T09:14:00Z", "2026-11-03", "11:14"],
    // Near midnight the local day is not the UTC day: the two lines name the same day as the full text.
    ["2026-11-02T22:30:00Z", "2026-11-03", "00:30"],
  ])(
    "IMP-01@poc FR 9: %s shows the local date with the time under it; the toggle keeps the full text",
    async (appliedAt, date, time) => {
      vi.stubEnv("TZ", "Europe/Kyiv");
      renderAt(HISTORY_AT, api([record({ appliedAt })]).client);
      const table = await screen.findByRole("table", { name: "Історія імпорту" });
      const cell = within(within(table).getAllByRole("row")[1]!).getAllByRole("cell")[0]!;
      const toggle = within(cell).getByRole("button");
      // The message joins the parts of a date with non-breaking spaces.
      expect(toggle.getAttribute("aria-label")!.replace(/\s/g, " ")).toContain(
        formatDateTime("uk", appliedAt, "Europe/Kyiv"),
      );
      const lines = [...toggle.querySelectorAll(".ws-tx-when > span")].map((line) => line.textContent);
      expect(lines).toEqual([formatDate("uk", date), time]);
    },
  );

  it("IMP-01@poc FR 9: the author, versions, template or profile and the link to the original are in the batch's expandable row, which toggles aria-expanded", async () => {
    renderAt(HISTORY_AT, api([record()]).client);
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    const toggle = within(table).getByRole("button", { name: /^Подробиці імпорту від / });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Closed: none of the extra fields is on the screen.
    expect(within(table).queryByText("Ви")).toBeNull();
    expect(within(table).queryByRole("button", { name: "Оригінал mono_zhovten.csv" })).toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const detail = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(detail).toBeTruthy();
    expect(within(detail).getByText("Ви")).toBeTruthy();
    expect(within(detail).getByText("Завершено")).toBeTruthy();
    expect(within(detail).getByText("Профілі банків, набір 7")).toBeTruthy();
    expect(within(detail).getByText("Шаблон «Raiffeisen · виписка XLSX», версія 3")).toBeTruthy();
    expect(within(detail).getAllByText("Версія розпізнавання 2")).toHaveLength(2);
    expect(within(detail).getByRole("button", { name: "Оригінал mono_zhovten.csv" })).toBeTruthy();
    expect(within(detail).getByRole("button", { name: "Оригінал raiffeisen_q3.xlsx" })).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(table).queryByText("Ви")).toBeNull();
  });

  it("IMP-01@poc FR 9: the toggle of the expandable row is operated from the keyboard: a native button, first in the table's Tab order (Enter and Space are checked in the browser, e2e)", async () => {
    renderAt(HISTORY_AT, api([record()]).client);
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    const toggle = within(table).getByRole("button", { name: /^Подробиці імпорту від / });
    // jsdom does not turn Enter or Space into a click, so the test pins what makes the browser do it: a real
    // `<button type="button">` that is not taken out of the Tab order, and no other stop before it.
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.getAttribute("type")).toBe("button");
    expect(toggle.tabIndex).toBe(0);
    const stops = Array.from(table.querySelectorAll<HTMLElement>("button, a[href], [tabindex]")).filter(
      (e) => e.tabIndex >= 0,
    );
    expect(stops[0]).toBe(toggle);
    toggle.focus();
    expect(document.activeElement).toBe(toggle);
  });

  it("IMP-01@poc FR 9: another member is named as such in the expanded row, a rolled-back batch is «Відкочено» and failed rows are in «Помилки»", async () => {
    renderAt(
      HISTORY_AT,
      api([
        record({ counts: { import: 1, failed: 2 }, author: "member" }),
        record({
          batch: { id: BATCH.replace(/1$/, "2"), name: null, state: "rolled-back", rollbackUntil: null },
        }),
      ]).client,
    );
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    const rows = within(table).getAllByRole("row");
    expect(within(rows[1]!).getAllByRole("cell")[6]!.textContent).toBe("2");
    expect(within(table).getByText("Імпорт скасовано")).toBeTruthy();
    fireEvent.click(within(rows[1]!).getByRole("button", { name: /^Подробиці імпорту від / }));
    expect(within(table).getByText("Інший учасник")).toBeTruthy();
    expect(within(table).getByText("З помилками")).toBeTruthy();
  });

  it("IMP-01@poc FR 9: «Оригінал» in the expanded row asks for the file's signed link and opens it; a refusal is said", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { client, calls } = api([record()], {
      [`POST /v1/import/batches/${BATCH}/files/${FILE_A}/link`]: {
        status: 200,
        body: { token: "tok-1", expiresAt: "2026-11-03T09:29:00Z" },
      },
    });
    renderAt(HISTORY_AT, client);
    fireEvent.click(await screen.findByRole("button", { name: /^Подробиці імпорту від / }));
    // Each button names its file: two «Оригінал» buttons are told apart by a screen reader.
    const first = await screen.findByRole("button", { name: "Оригінал mono_zhovten.csv" });
    const second = await screen.findByRole("button", { name: "Оригінал raiffeisen_q3.xlsx" });
    fireEvent.click(first);
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0]![0])).toMatch(/\/v1\/import\/originals\/tok-1$/);
    expect(calls.some((c) => c.path.endsWith(`/files/${FILE_A}/link`))).toBe(true);
    fireEvent.click(second);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Не вдалося відкрити оригінал. Спробуйте ще раз.",
    );
    opened.mockRestore();
  });

  it("IMP-01@poc FR 9: no records is the empty state with the way to import; a failed read is the error with «Спробувати ще раз»", async () => {
    renderAt(HISTORY_AT, api([]).client);
    expect(await screen.findByText("Імпортів ще немає")).toBeTruthy();
    cleanup();
    renderAt(HISTORY_AT, api({ status: 500, body: { code: "INTERNAL", status: 500 } }).client);
    expect(await screen.findByText("Не вдалося завантажити історію імпорту.")).toBeTruthy();
  });

  it("IMP-01@poc FR 9: «Показати ще» reads the next page and adds its records", async () => {
    let page = 0;
    const second = record({
      batch: { id: BATCH.replace(/1$/, "3"), name: null, state: "applied", rollbackUntil: null },
      counts: { import: 7 },
    });
    const { client } = api(
      {
        status: 200,
        body: { items: [record()], nextCursor: "c1" },
      },
      {
        "GET /v1/import/history": () => {
          page += 1;
          return page === 1
            ? { status: 200, body: { items: [record()], nextCursor: "c1" } }
            : { status: 200, body: { items: [second], nextCursor: null } };
        },
      },
    );
    renderAt(HISTORY_AT, client);
    fireEvent.click(await screen.findByRole("button", { name: "Показати ще" }));
    const rows = within(await screen.findByRole("table", { name: "Історія імпорту" })).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[2]!).getAllByRole("cell")[3]!.textContent).toBe("7");
    expect(screen.queryByRole("button", { name: "Показати ще" })).toBeNull();
  });

  it("IMP-01@poc FR 9: the tab reads in English: the columns, the expanded row's profile and author, the reconciliation", async () => {
    const child = CHILDREN.find((c) => c.id === "importHistory")!;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={api([record()]).client}>
          <ImportPage child={child} tab="history" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const table = await screen.findByRole("table", { name: "Import history" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Date", "File", "Account", "Imported", "Skipped", "Duplicates", "Errors", "Reconciliation"]);
    expect(within(table).getByText("Balance matches")).toBeTruthy();
    fireEvent.click(within(table).getByRole("button", { name: /^Details of the import from / }));
    expect(within(table).getByText("Bank profiles, set 7")).toBeTruthy();
    expect(within(table).getByText("Template “Raiffeisen · виписка XLSX”, version 3")).toBeTruthy();
    expect(within(table).getByText("You")).toBeTruthy();
  });

  it("IMP-01@poc FR 9: the stylesheet wraps long names inside the column; no sideways scroll and tokens only", () => {
    expect(css).toMatch(/\.imh-wrap[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).not.toMatch(/overflow-x:\s*(scroll|auto)/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/z-index/);
  });
});
