import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderAt, resetAuthState, type Call } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { BATCH, F1, message, wizardApi } from "./imp08-refusals.testing.ts";
import { resetNewPairs } from "./newPairs.ts";
import { POLLING } from "./useImportStep.ts";

vi.setConfig({ testTimeout: 30_000 });

/**
 * IMP-01@PoC FR 11 on «Перевірка»: the question says the true reason, lists every row with an error and is skipped by
 * the person's own action. Invented data only.
 */
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;

interface ErrorRow {
  row: number;
  issue: string | null;
  issueDetail?: string | null;
  unread?: string | null;
  flags?: string[];
  account?: string | null;
  fileRow?: number | null;
}

const fee = (row: number): ErrorRow => ({ row, issue: "fee", issueDetail: "fee-basis" });
const range = (n: number) => Array.from({ length: n }, (_, i) => i + 2);

/** A file whose error rows come in pages of 50, its values in pages of 100, as the API gives them. */
function open(rows: readonly ErrorRow[], { accountId = ACCOUNT }: { accountId?: string | null } = {}) {
  let skipped = new Set<number>();
  const sent: unknown[] = [];
  const left = () => rows.filter((r) => !skipped.has(r.row));
  const page = <T,>(all: readonly T[], u: URL, size: number) => {
    const at = Number(u.searchParams.get("cursor") ?? 0);
    return {
      status: 200,
      body: {
        items: all.slice(at, at + size),
        nextCursor: at + size < all.length ? String(at + size) : null,
      },
    };
  };
  const reviewRow = (r: ErrorRow, state: string) => ({
    issueDetail: null,
    unread: null,
    flags: [],
    account: null,
    fileRow: null,
    reading: null,
    state,
    ...r,
  });
  const api = wizardApi({
    accountId,
    over: {
      [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
        status: 200,
        body: {
          ready: left().length === 0,
          codes: left().length ? ["review-rows"] : [],
          refusals: left().length
            ? [
                {
                  code: "review-rows",
                  message: message["review-rows"],
                  files: [{ fileId: F1, count: left().length, rows: [2] }],
                },
              ]
            : [],
          files: [{ fileId: F1, balance: null, history: null, system: {}, openFlags: [] }],
        },
      }),
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c: Call) => {
        const made = (c.body as { decisions: { row: number; action: string }[] }).decisions;
        sent.push(...made);
        skipped = new Set([...skipped, ...made.map((d) => d.row)]);
        return { status: 200, body: {} };
      },
      [`GET ${FILE}/review`]: () => ({
        status: 200,
        body: {
          counts: {
            rows: rows.length + 10,
            states: { ok: 10, error: left().length, excluded: skipped.size },
            changed: 0,
            signUnconfirmed: 0,
          },
          signGroup: { rows: 0, action: null },
          analysis: { table: { headerRow: 1, dataRows: 1, evidence: [] }, columns: [], dates: null },
          encoding: null,
          delimiter: null,
        },
      }),
      [`GET ${FILE}/review/rows`]: (_c: Call, u: URL) => {
        const filter = u.searchParams.get("filter");
        if (filter === "error")
          return page(
            left().map((r) => reviewRow(r, "error")),
            u,
            50,
          );
        if (filter === "excluded")
          return page(
            rows.filter((r) => skipped.has(r.row)).map((r) => reviewRow(r, "excluded")),
            u,
            50,
          );
        return page([], u, 50);
      },
      [`GET ${FILE}/rows`]: (_c: Call, u: URL) =>
        page(
          rows.map((r) => ({
            row: r.row,
            date: r.unread === "no-date" ? null : "2025-03-07",
            currency: "EUR",
            legs: r.unread === "no-amount" ? [] : [{ amount: `-${r.row}.50`, currency: "EUR" }],
            counterparty: `Вигадана крамниця ${r.row}`,
            description: null,
          })),
          u,
          100,
        ),
      [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ({
        status: 200,
        body: {
          rowCount: left().length,
          files: [{ fileId: F1, rows: left().map((r) => r.row), leftOut: [...skipped] }],
          accounts: left().length
            ? [
                {
                  fileId: F1,
                  accountId: null,
                  name: null,
                  rows: left().length,
                  sums: [],
                  unknownAmountRows: 0,
                  unknownCurrencyRows: left().length,
                },
              ]
            : [],
        },
      }),
    },
  });
  renderAt(`#${importPath(BATCH, "review")}`, api.client);
  return { sent, calls: api.calls };
}

const title = async () => (await screen.findByRole("heading", { level: 3 })).textContent!.replace(/\s/g, " ");
const list = () => screen.getByRole("table", { name: /Рядки з помилкою/ });
const listed = () => screen.findByRole("table", { name: /Рядки з помилкою/ });
const bodyRows = () => within(list()).getAllByRole("row").slice(1);
const applyButton = () => screen.getByText("Застосувати").closest("a, button")!;
const skip = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Пропустити ці рядки" }));
  const dialog = await screen.findByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Пропустити" }));
  return dialog;
};

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetNewPairs();
  POLLING.ms = 5;
});
afterEach(cleanup);

describe("IMP-01@poc FR 11: the true reason", () => {
  it("IMP-01@poc FR 11: one reason for every row is named in the title, not «без суми»", async () => {
    open(range(4).map(fee));
    expect(await title()).toBe("4 рядки: не видно, чи сума вже містить комісію");
    expect(document.body.textContent).not.toContain("без суми");
    expect(document.querySelector(".imp-q-reasons")).toBeNull();
  });

  it("IMP-01@poc FR 11: several reasons are listed, each with its number of rows", async () => {
    open([
      fee(2),
      fee(3),
      { row: 4, issue: "fee", flags: ["fee-unreadable"] },
      { row: 5, issue: "currency", flags: ["currency-missing"] },
      { row: 6, issue: "unreadable", unread: "no-amount" },
    ]);
    expect(await title()).toBe("5 рядків не можна імпортувати");
    const items = [...document.querySelectorAll(".imp-q-reasons li")].map((li) =>
      li.textContent!.replace(/\s/g, " "),
    );
    expect(items).toEqual([
      "не видно, чи сума вже містить комісію — 2 рядки",
      "комісію не вдалося прочитати — 1 рядок",
      "немає валюти — 1 рядок",
      "немає суми — 1 рядок",
    ]);
  });

  it("IMP-01@poc FR 11: a reason this screen does not know gets a neutral text", async () => {
    open([{ row: 2, issue: "brand-new-code" }]);
    expect(await title()).toBe("1 рядок не можна імпортувати");
    expect(await within(await listed()).findByText("інша причина")).toBeTruthy();
    expect(document.body.textContent).not.toContain("без суми");
  });
});

describe("IMP-01@poc FR 11: all the rows of the question", () => {
  it("IMP-01@poc FR 11: three rows are shown; opened, the list pages through every row, also from a later page of the API", async () => {
    const { calls } = open(range(160).map(fee));
    await listed();
    await waitFor(() => expect(bodyRows()).toHaveLength(3));
    expect(await within(list()).findByText("Вигадана крамниця 2")).toBeTruthy();
    expect(within(bodyRows()[0]!).getByText(/2,50/)).toBeTruthy();
    const more = screen.getByRole("button", { name: "Показати всі рядки (160)" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    await waitFor(() => expect(bodyRows()).toHaveLength(50));
    for (const from of [53, 103, 153]) {
      await waitFor(() => expect(bodyRows()).toHaveLength(50));
      fireEvent.click(screen.getByRole("button", { name: /Наступна/ }));
      if (from < 153) expect(await screen.findByText(`Вигадана крамниця ${from - 1}`)).toBeTruthy();
    }
    // The last page: rows 152–161, read from the fourth page of the error rows and the second of the file's rows.
    expect(await screen.findByText("Вигадана крамниця 161")).toBeTruthy();
    expect(bodyRows()).toHaveLength(10);
    expect(calls.filter((c) => c.path.endsWith(`/files/${F1}/rows`))).toHaveLength(2);
  });

  it("IMP-01@poc FR 11: a value that did not read is «—», the number is the file's row", async () => {
    open([
      { row: 2, issue: "unreadable", unread: "no-amount", fileRow: 41 },
      { row: 3, issue: "unreadable", unread: "no-date" },
    ]);
    expect(await screen.findByText("Вигадана крамниця 2")).toBeTruthy();
    const cells = (i: number) =>
      within(bodyRows()[i]!)
        .getAllByRole("cell")
        .map((c) => c.textContent);
    expect(cells(0)[0]).toBe("41");
    expect(cells(0)[3]).toBe("—");
    expect(cells(1)[1]).toBe("—");
  });
});

describe("IMP-01@poc FR 11: skipping", () => {
  it("IMP-01@poc FR 11: every error row is a fee-basis row: after the skip «Застосувати» is active and nothing asks to skip", async () => {
    const { sent } = open(range(3).map(fee));
    await screen.findByRole("heading", { level: 3 });
    expect(applyButton().getAttribute("aria-disabled")).toBe("true");
    await skip();
    await waitFor(() => expect(applyButton().getAttribute("aria-disabled")).not.toBe("true"));
    expect(sent).toHaveLength(3);
    expect(document.body.textContent).not.toMatch(/пропустіть|Пропустити/);
    expect(screen.queryByRole("table", { name: /Рядки з помилкою/ })).toBeNull();
  });

  it("IMP-01@poc FR 11: a row that only waits for the account's currency is neither counted, listed nor skipped", async () => {
    const { sent } = open([{ row: 2, issue: "currency", flags: ["currency-missing"] }, fee(3)], {
      accountId: null,
    });
    expect(await title()).toBe("1 рядок: не видно, чи сума вже містить комісію");
    await waitFor(() => expect(bodyRows()).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Пропустити ці рядки" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent!.replace(/\s/g, " ")).toContain("Буде пропущено: 1 рядок");
    expect(dialog.textContent).not.toMatch(/2\sрядки/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Пропустити" }));
    await waitFor(() => expect(sent).toEqual([{ kind: "row", fileId: F1, row: 3, action: "exclude" }]));
  });
});
