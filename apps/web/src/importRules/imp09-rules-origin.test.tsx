import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { BATCH, F1, message, wizardApi, type Model } from "../import/imp08-refusals.testing.ts";
import { POLLING } from "../import/useImportStep.ts";
import { importPath, rulesPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

vi.setConfig({ testTimeout: 30_000 });

/**
 * IMP-09@poc FR 1, IMP-08@main-flows FR 6, FR 12: «Правила розбору» return to the step they were opened from — by cancel,
 * by «назад» of a failed read and after the apply — so «Рахунки» is not jumped over. Synthetic data only.
 */
const BASE = `/v1/import/batches/${BATCH}/files/${F1}`;
const side = {
  row: 2,
  date: "2026-10-05",
  amount: "-1.00",
  currency: "UAH",
  description: "SILPO",
  counterparty: null,
  account: null,
  state: "ok",
};
const check = {
  rowsBefore: 7,
  rowsAfter: 7,
  changed: 1,
  added: 0,
  removed: 0,
  decisionsCarried: 0,
  decisionsAtRisk: 0,
  decisionsLost: [],
  errorsFixed: 0,
  errorsAfter: 0,
  formatChanged: false,
  recipeFormat: "match",
  more: false,
  changes: [{ change: "changed", before: side, after: side }],
};
const editor: Record<string, (c: Call, u: URL) => Reply> = {
  [`GET ${BASE}/review/table`]: () => ({
    status: 200,
    body: {
      columns: 2,
      width: 2,
      from: 1,
      sheet: null,
      sheets: [],
      totalRows: 2,
      rows: [{ row: 1, cells: ["Дата", "Сума"] }],
    },
  }),
  [`POST ${BASE}/reparse/rows`]: () => ({
    status: 200,
    body: {
      from: 1,
      more: false,
      rowCount: 7,
      rows: [],
      states: { ok: 7 },
      columns: [],
      unread: { count: 0, examples: [] },
    },
  }),
  [`POST ${BASE}/reparse/preview`]: () => ({ status: 200, body: check }),
  [`POST ${BASE}/reparse`]: () => ({ status: 200, body: { ...check, state: "parsed" } }),
};
/** A file with several accounts, undecided until «Рахунки» sends its decisions. */
const several: Model = {
  accountId: null,
  refusals: [
    {
      code: "file-accounts",
      message: message["file-accounts"],
      files: [{ fileId: F1, accounts: ["a0", "a1"], wide: false, flags: [] }],
    },
  ],
};
const open = (hash: string, over: Model["over"] = {}) => {
  const api = wizardApi({ ...several, over: { ...editor, ...over } });
  renderAt(hash, api.client);
  return api;
};
const hashOf = (step: "files" | "review") => `#${importPath(BATCH, step)}`;
const rulesHash = (from: "files" | "review") => `#${rulesPath(BATCH, F1, null, from)}`;
const applyInEditor = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Перевірити на всьому файлі" }));
  const dialog = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
  await within(dialog).findByText("Змінено: 1");
  const apply = within(dialog).getByRole("button", { name: "Прочитати за новими правилами" });
  const confirm = within(dialog).queryByRole("checkbox");
  if (confirm) fireEvent.click(confirm);
  fireEvent.click(apply);
};

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  window.localStorage.clear();
  POLLING.ms = 5;
});
afterEach(cleanup);

describe.each(["files", "review"] as const)("IMP-09@poc FR 1: rules opened from «%s»", (from) => {
  it("CMP-14@main-flows «Кроки · стани»: the row over the rules is in the page size", async () => {
    open(rulesHash(from));
    await screen.findByRole("button", { name: "Скасувати" });
    expect(screen.getByRole("list", { name: "Кроки імпорту" }).getAttribute("data-size")).toBe("page");
  });

  it("CMP-14@main-flows «Крок, якого може не бути»: the row shows the step the rules were opened from as the current one", async () => {
    open(rulesHash(from));
    await screen.findByRole("button", { name: "Скасувати" });
    const current = screen
      .getByRole("list", { name: "Кроки імпорту" })
      .querySelector('[aria-current="step"]');
    expect(current?.textContent).toContain(from === "files" ? "Файли" : "Перевірка");
  });

  it("IMP-08@main-flows AC26: «Категорії» marked «!» opens from the row over the rules", async () => {
    window.localStorage.setItem(
      `ws.import.row.${BATCH}`,
      JSON.stringify({ ids: ["files", "accounts", "review", "result"], fresh: true }),
    );
    const api = wizardApi({ ...several, categories: true, over: editor });
    renderAt(rulesHash(from), api.client);
    // The row is mounted again when the file is read: press it after that.
    await screen.findByRole("button", { name: "Скасувати" });
    fireEvent.click(await screen.findByRole("button", { name: /Категорії — є нове/ }));
    await waitFor(() => expect(window.location.hash).toBe(`#${importPath(BATCH, "categories")}`));
  });

  it("IMP-08@main-flows FR 6: cancel returns there", async () => {
    open(rulesHash(from));
    fireEvent.click(await screen.findByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(window.location.hash).toBe(hashOf(from)));
  });

  it("IMP-08@main-flows FR 6: «назад» of a file that cannot be read returns there", async () => {
    open(rulesHash(from), { [`GET /v1/import/batches/${BATCH}`]: () => problem(500, "INTERNAL") });
    fireEvent.click(
      await screen.findByRole("button", { name: from === "review" ? "Назад до перевірки" : "До файлів" }),
    );
    await waitFor(() => expect(window.location.hash).toBe(hashOf(from)));
  });

  it("IMP-08@main-flows FR 6: the apply returns there", async () => {
    open(rulesHash(from));
    await applyInEditor();
    await waitFor(() => expect(window.location.hash).toBe(hashOf(from)));
  });
});

describe("IMP-08@main-flows FR 6, FR 12: the whole path of a multi-account file", () => {
  it("IMP-08@main-flows FR 6: «Файли» → rules → apply → «Файли» → «Рахунки» → «Перевірка»", async () => {
    // «Далі» of «Рахунки» saves a decision for each account; the server is then ready.
    open(hashOf("files"), {
      "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
      [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: [] } }),
    });
    fireEvent.click(await screen.findByRole("link", { name: "Змінити, як читати файл" }));
    await applyInEditor();
    await waitFor(() => expect(window.location.hash).toBe(hashOf("files")));
    fireEvent.click(await screen.findByRole("button", { name: /Далі: рахунки/ }));
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    fireEvent.click(await screen.findByRole("button", { name: "Далі: перевірка" }));
    expect(await screen.findByText("Рахунки не визначено")).toBeTruthy();
    expect(window.location.hash).toBe(hashOf("review"));
  });
});

describe("DS-14@accounts FR 12 — the buttons of the rules editor stand in the pinned action bar", () => {
  it.each(["files", "review"] as const)(
    "DS-14@accounts AC10, SCR-02 «Майстер»: opened from «%s» — «Скасувати», «Зберегти як шаблон», «Перевірити на всьому файлі»",
    async (from) => {
      open(rulesHash(from));
      await screen.findByRole("button", { name: "Скасувати" });
      const group = screen.getByRole("group", { name: "Дії майстра" });
      expect(group.parentElement!.classList.contains("ws-action-bar")).toBe(true);
      expect([...group.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
        "Скасувати",
        "Зберегти як шаблон",
        "Перевірити на всьому файлі",
      ]);
    },
  );
});
