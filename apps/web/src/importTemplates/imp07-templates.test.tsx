import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { CHILDREN, resolveRoute } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { ImportPage } from "./TemplatesPage.tsx";

/**
 * IMP-07@PoC FR 13 (wave 2, row 143): S-294 «Імпорт · вкладка "Шаблони"» (canvas PocImportTemplates; «Тексти»
 * PocImportTemplatesTexts) on `GET /v1/import/recipes` and `GET /v1/accounts`. Synthetic templates and accounts only.
 * The dialog «Перечитати іншим шаблоном» is tested in `imp07-reparse.test.tsx`.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "importTemplates.css"), "utf8");

const ACC = "00000000-0000-4000-8000-000000000001";
const TEMPLATES_AT = "#/money/transactions/import/templates";

const template = (n: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`,
  name: `Шаблон ${n}`,
  scope: "space",
  accountId: null,
  fingerprint: "fp",
  schemaVersion: 1,
  stale: false,
  version: 1,
  useCount: n,
  lastUsedAt: "2026-11-03T09:00:00Z",
  createdAt: "2026-10-01T09:00:00Z",
  updatedAt: "2026-10-01T09:00:00Z",
  ...over,
});

const THREE = [
  template(1, { name: "monobank · картка", useCount: 14 }),
  template(2, {
    name: "Raiffeisen · виписка XLSX",
    scope: "account",
    accountId: ACC,
    useCount: 5,
    lastUsedAt: "2026-10-28T09:00:00Z",
  }),
  template(3, { name: "ПриватБанк · CSV (старий формат)", stale: true, useCount: 2, lastUsedAt: null }),
];

function api(items: unknown[] | Reply | (() => Reply | Promise<Reply>), extra: Record<string, Reply> = {}) {
  const list =
    typeof items === "function"
      ? items
      : Array.isArray(items)
        ? ({ status: 200, body: { items, nextCursor: null } } as Reply)
        : items;
  return fakeApi({
    "GET /v1/import/recipes": list,
    "GET /v1/accounts": {
      status: 200,
      body: { items: [{ id: ACC, name: "Поточний", status: "active" }], nextCursor: null },
    },
    ...extra,
  });
}

const open = (client: ReturnType<typeof fakeApi>["client"]) => renderAt(TEMPLATES_AT, client);
const go = (hash: string) => {
  window.location.hash = hash;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
};

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-07@PoC FR 13 — the address and the tabs of «Імпорт»", () => {
  it("IMP-07@PoC FR 13: «Шаблони» has its own address under «Транзакції → Імпорт», beside «Історія»", () => {
    expect(resolveRoute("/money/transactions/import/templates")).toMatchObject({
      kind: "child",
      child: { id: "importTemplates" },
    });
    expect(CHILDREN.find((c) => c.id === "importTemplates")?.path).toBe(
      "/money/transactions/import/templates",
    );
    expect(resolveRoute("/money/transactions/import")).toMatchObject({ child: { id: "importHistory" } });
  });

  it("IMP-07@PoC FR 13: the tab «Шаблони» stands beside «Історія», is selected on its address and the other tab is a link to the page «Імпорт»", async () => {
    open(api(THREE).client);
    const tabs = await screen.findByRole("tablist", { name: "Розділи імпорту" });
    const names = within(tabs)
      .getAllByRole("tab")
      .map((t) => t.textContent);
    expect(names).toEqual(["Історія", "Шаблони"]);
    expect(within(tabs).getByRole("tab", { name: "Шаблони" }).getAttribute("aria-selected")).toBe("true");
    expect(within(tabs).getByRole("tab", { name: "Історія" }).getAttribute("href")).toBe(
      "#/money/transactions/import",
    );
    expect(screen.getByRole("heading", { level: 1, name: "Імпорт" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Додати дані з файлів" })).toBeTruthy();
  });

  it("IMP-07@PoC FR 13: «Історія» opens the page «Імпорт» on its own tab without asking for the templates", async () => {
    const { client, calls } = api(THREE);
    renderAt("#/money/transactions/import", client);
    const tabs = await screen.findByRole("tablist", { name: "Розділи імпорту" });
    expect(within(tabs).getByRole("tab", { name: "Історія" }).getAttribute("aria-selected")).toBe("true");
    expect(calls.filter((c) => c.path === "/v1/import/recipes")).toHaveLength(0);
    go(within(tabs).getByRole("tab", { name: "Шаблони" }).getAttribute("href")!);
    expect(await screen.findByRole("table", { name: "Шаблони розпізнавання файлів" })).toBeTruthy();
  });
});

describe("IMP-07@PoC FR 13 — the list of the space's templates", () => {
  it("IMP-07@PoC FR 13: each template shows its name, scope (the space or the account by name), uses, last use and state", async () => {
    open(api(THREE).client);
    const table = await screen.findByRole("table", { name: "Шаблони розпізнавання файлів" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent?.replace(/[↕▲▼]/g, "").trim());
    expect(headers).toEqual(["Назва", "Область", "Використань", "Останнє використання", "Стан"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    const first = within(rows[0]!);
    expect(first.getByText("monobank · картка")).toBeTruthy();
    expect(first.getByText("Простір")).toBeTruthy();
    expect(first.getByText("14")).toBeTruthy();
    expect(first.getByText("3 лист. 2026 р.")).toBeTruthy();
    expect(first.getByText("Активний")).toBeTruthy();
    const second = within(rows[1]!);
    expect(second.getByText("Рахунок Поточний")).toBeTruthy();
    expect(second.getByText("28 жовт. 2026 р.")).toBeTruthy();
    expect(within(rows[2]!).getByText("ще не використовувався")).toBeTruthy();
    expect(screen.getByText(/Шаблони створюються під час імпорту/)).toBeTruthy();
  });

  it("IMP-07@PoC FR 5: a template of an old recipe schema reads «Застарілий» with a mark and a word, says it is not applied, and not «Потребує перевірки»", async () => {
    open(api(THREE).client);
    const row = (await screen.findByText("ПриватБанк · CSV (старий формат)")).closest("tr")!;
    const badge = within(row).getByText("Застарілий").closest(".ws-badge")!;
    expect(badge.getAttribute("data-tone")).toBe("attention");
    expect(badge.textContent).toContain("!");
    expect(within(row).getByText("Не застосовується, доки його не збережуть знову з редактора")).toBeTruthy();
    expect(screen.queryByText("Потребує перевірки")).toBeNull();
    expect(within(row).queryByText("Активний")).toBeNull();
  });

  it("IMP-07@PoC FR 13: the name, the uses and the last use sort the list; the sort is on the header's button", async () => {
    open(api(THREE).client);
    await screen.findByRole("table", { name: "Шаблони розпізнавання файлів" });
    const order = () =>
      screen
        .getAllByRole("row")
        .slice(1)
        .map((r) => within(r).getAllByRole("cell")[0]!.textContent);
    fireEvent.click(screen.getByRole("button", { name: /Використань/ }));
    expect(order()[0]).toContain("ПриватБанк");
    fireEvent.click(screen.getByRole("button", { name: /Використань/ }));
    expect(order()[0]).toContain("monobank");
  });

  it("IMP-07@PoC FR 13: a scope «рахунок» whose account name cannot be read still shows «Рахунок»", async () => {
    open(api(THREE, { "GET /v1/accounts": problem(500, "INTERNAL") }).client);
    const row = (await screen.findByText("Raiffeisen · виписка XLSX")).closest("tr")!;
    expect(within(row).getByText("Рахунок")).toBeTruthy();
  });
});

describe("IMP-07@PoC FR 13 — the states of the tab", () => {
  it("IMP-07@PoC FR 13: empty — «Шаблонів ще немає» with the sentence of the requirement and the way to an import", async () => {
    open(api([]).client);
    expect(await screen.findByText("Шаблонів ще немає")).toBeTruthy();
    expect(screen.getByText("Виправте розпізнавання файлу і збережіть як шаблон")).toBeTruthy();
    const imports = screen.getAllByRole("link", { name: "Додати дані з файлів" });
    expect(imports).toHaveLength(2);
    // Only one primary button on the page (CMP-01 AC1): the one in the empty state is secondary.
    expect(imports.filter((a) => a.classList.contains("ws-button-primary"))).toHaveLength(1);
  });

  it("IMP-07@PoC FR 13: loading — a skeleton in the shape of the table while the list is asked for", async () => {
    open(api(() => new Promise<Reply>(() => undefined)).client);
    expect(await screen.findByLabelText("Завантажуємо шаблони")).toBeTruthy();
    expect(screen.getByLabelText("Завантажуємо шаблони").getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("IMP-07@PoC FR 13: error — «✕ Помилка», what failed, the code, and «Спробувати ще раз» reads the list again", async () => {
    let fail = true;
    const { client, calls } = api(() =>
      fail ? problem(500, "INTERNAL") : { status: 200, body: { items: THREE, nextCursor: null } },
    );
    open(client);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Помилка");
    expect(alert.textContent).toContain("Не вдалося завантажити шаблони.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByRole("table", { name: "Шаблони розпізнавання файлів" })).toBeTruthy();
    expect(calls.filter((c: Call) => c.path === "/v1/import/recipes")).toHaveLength(2);
  });

  it("IMP-07@PoC FR 13: too many requests (429) says so with the wait the server named, and without one says «трохи згодом»", async () => {
    open(api(() => problem(429, "RATE_LIMITED", { "retry-after": "17" })).client);
    expect(plain((await screen.findByRole("alert")).textContent)).toContain(
      "Забагато запитів. Спробуйте за 17 с.",
    );
    cleanup();
    open(api(() => problem(429, "RATE_LIMITED")).client);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Забагато запитів. Спробуйте трохи згодом.",
    );
  });

  it("IMP-07@PoC FR 13: no connection is the same error state, not a lasting skeleton", async () => {
    open(api(() => "network").client);
    expect((await screen.findByRole("alert")).textContent).toContain("Не вдалося завантажити шаблони.");
  });
});

describe("IMP-07@PoC FR 13 — keyboard, accessibility, i18n", () => {
  it("IMP-07@PoC FR 13: the tabs move with the arrow keys and only the selected tab is in the Tab order", async () => {
    open(api(THREE).client);
    const tabs = await screen.findByRole("tablist", { name: "Розділи імпорту" });
    const [history, templates] = within(tabs).getAllByRole("tab");
    expect(templates!.getAttribute("tabindex")).toBe("0");
    expect(history!.getAttribute("tabindex")).toBe("-1");
    templates!.focus();
    fireEvent.keyDown(templates!, { key: "ArrowLeft" });
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions/import"));
  });

  it("IMP-07@PoC FR 13: the table is named, the sort buttons are reachable, and the state is a word beside its mark", async () => {
    open(api(THREE).client);
    const table = await screen.findByRole("table", { name: "Шаблони розпізнавання файлів" });
    expect(within(table).getAllByRole("button").length).toBeGreaterThanOrEqual(3);
    for (const badge of table.querySelectorAll(".ws-badge")) {
      expect(badge.querySelector("[aria-hidden='true']")?.textContent).toMatch(/\S/);
      expect(badge.querySelector(".ws-badge-label")?.textContent).toMatch(/\S/);
    }
  });

  it("IMP-07@PoC FR 13: the tab reads in English too: the tabs, the columns, the states and the hint", async () => {
    const { client } = api(THREE);
    const child = CHILDREN.find((c) => c.id === "importTemplates")!;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ImportPage child={child} tab="templates" />
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(await screen.findByRole("tab", { name: "Templates" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "History" })).toBeTruthy();
    expect(await screen.findByRole("table", { name: "File recognition templates" })).toBeTruthy();
    expect(screen.getByText("Outdated")).toBeTruthy();
    expect(within(screen.getByRole("table")).getAllByText("Active")).toHaveLength(2);
    expect(screen.getByText("Account Поточний")).toBeTruthy();
    expect(screen.getByText(/Templates are created during import/)).toBeTruthy();
  });

  it("IMP-07@PoC FR 13: the stylesheet lets a 60-character name and one long word wrap inside the column; no sideways scroll and tokens only", () => {
    expect(css).toMatch(/\.imt-name[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).toMatch(/\.imt[^{]*\{[^}]*min-width: 0/s);
    expect(css).not.toMatch(/overflow-x:\s*(scroll|auto)/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/z-index/);
  });
});
