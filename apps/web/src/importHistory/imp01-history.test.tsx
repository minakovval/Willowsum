import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { CHILDREN } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { ImportPage } from "../importTemplates/TemplatesPage.tsx";

/**
 * IMP-01@PoC FR 9 (wave 2, row 140): S-163 «Імпорт · вкладка "Історія"» on `GET /v1/import/history`, `GET /v1/accounts`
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
  files: [
    {
      fileId: FILE_A,
      fileName: "mono_zhovten.csv",
      accountId: ACC,
      recipe: null,
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: "agrees",
    },
    {
      fileId: FILE_B,
      fileName: "raiffeisen_q3.xlsx",
      accountId: ACC,
      recipe: { id: RECIPE, version: 3 },
      engineVersion: "2",
      profileSetVersion: "7",
      reconciliation: "mismatch-kept",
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

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-01@PoC FR 9 — the record of a batch in the history", () => {
  it("IMP-01@PoC FR 9: a row holds the date, the author, each file's account, the template or profile with its version, the engine version, the counts and the reconciliation state", async () => {
    renderAt(HISTORY_AT, api([record()]).client);
    const table = await screen.findByRole("table", { name: "Історія імпорту" });
    const row = within(table).getAllByRole("row")[1]!;
    const text = row.textContent ?? "";
    expect(text).toContain("Ви");
    expect(text).toContain("mono_zhovten.csv");
    expect(text).toContain("raiffeisen_q3.xlsx");
    // The account of a closed account is still named.
    expect(within(row).getAllByText("Картка ··4417")).toHaveLength(2);
    expect(within(row).getByText("Профілі банків, набір 7")).toBeTruthy();
    expect(within(row).getByText("Шаблон «Raiffeisen · виписка XLSX», версія 3")).toBeTruthy();
    expect(within(row).getByText("Рушій розпізнавання 2")).toBeTruthy();
    expect(within(row).getByText("Імпортовано: 128")).toBeTruthy();
    expect(within(row).getByText("Пропущено рядків: 5")).toBeTruthy();
    expect(within(row).getByText("Дублів: 5")).toBeTruthy();
    expect(within(row).getByText("Помилок: 0")).toBeTruthy();
    expect(within(row).getByText("Залишок збігається")).toBeTruthy();
    expect(within(row).getByText("Розбіжність, залишок без змін")).toBeTruthy();
    expect(within(row).getByText("Завершено")).toBeTruthy();
  });

  it("IMP-01@PoC FR 9: a batch with failed rows is «З помилками», a rolled-back one «Відкочено», another member is named as such", async () => {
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
    expect(within(table).getByText("З помилками")).toBeTruthy();
    expect(within(table).getByText("Інший учасник")).toBeTruthy();
    expect(within(table).getByText("Відкочено")).toBeTruthy();
  });

  it("IMP-01@PoC FR 9: «Оригінал» asks for the file's signed link and opens it; a refusal is said", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { client, calls } = api([record()], {
      [`POST /v1/import/batches/${BATCH}/files/${FILE_A}/link`]: {
        status: 200,
        body: { token: "tok-1", expiresAt: "2026-11-03T09:29:00Z" },
      },
    });
    renderAt(HISTORY_AT, client);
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

  it("IMP-01@PoC FR 9: no records is the empty state with the way to import; a failed read is the error with «Спробувати ще раз»", async () => {
    renderAt(HISTORY_AT, api([]).client);
    expect(await screen.findByText("Імпортів ще немає")).toBeTruthy();
    cleanup();
    renderAt(HISTORY_AT, api({ status: 500, body: { code: "INTERNAL", status: 500 } }).client);
    expect(await screen.findByText("Не вдалося завантажити історію імпорту.")).toBeTruthy();
  });

  it("IMP-01@PoC FR 9: «Показати ще» reads the next page and adds its records", async () => {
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
    expect(await screen.findByText("Імпортовано: 7")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Показати ще" })).toBeNull();
  });

  it("IMP-01@PoC FR 9: the tab reads in English: the columns, the profile, the counts and the reconciliation", async () => {
    const child = CHILDREN.find((c) => c.id === "importHistory")!;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={api([record()]).client}>
          <ImportPage child={child} tab="history" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const table = await screen.findByRole("table", { name: "Import history" });
    expect(within(table).getByText("Author")).toBeTruthy();
    expect(within(table).getByText("Bank profiles, set 7")).toBeTruthy();
    expect(within(table).getByText("Template “Raiffeisen · виписка XLSX”, version 3")).toBeTruthy();
    expect(within(table).getByText("Imported: 128")).toBeTruthy();
    expect(within(table).getByText("Balance matches")).toBeTruthy();
    expect(within(table).getByText("You")).toBeTruthy();
  });

  it("IMP-01@PoC FR 9: the stylesheet wraps long names inside the column; no sideways scroll and tokens only", () => {
    expect(css).toMatch(/\.imh-wrap[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).not.toMatch(/overflow-x:\s*(scroll|auto)/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/z-index/);
  });
});
