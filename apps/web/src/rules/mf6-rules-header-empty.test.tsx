import { act, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resetReviewCount } from "../transactions/reviewCount.ts";
import type { Rule } from "./api.ts";

/**
 * BUD-14@main-flows AC11, AC13; BUD-21@main-flows FR2; IMP-08@main-flows FR1: the header and the empty state of
 * «Правила категорій». BUD-14 criterion 12, not covered here (transactions «з файлу», no rules) needs a category-source filter the
 * transactions API lacks: a follow-up. Synthetic data only.
 */
const PATH = "#/money/transactions/rules";
const RULE: Rule = {
  id: "00000000-0000-4000-8000-0000000000e1",
  position: 1,
  conditions: [{ field: "merchant", operator: "equals", value: "Сільпо" }],
  accountIds: [],
  categoryId: "00000000-0000-4000-8000-0000000000c1",
  enabled: true,
  needsAttention: null,
  appliedCount: 0,
  tags: [],
  origin: null,
};

function open(rules: Rule[], transactions: number | Reply | (() => Promise<Reply>), pending = 0) {
  const tx =
    typeof transactions === "number"
      ? ({ status: 200, body: { items: [], count: transactions, summary: {} } } satisfies Reply)
      : transactions;
  const fake = fakeApi({
    "GET /v1/category-rules": { status: 200, body: { items: rules } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    // The server takes only the list page sizes 25, 50, 100 (LIST_PAGE_QUERY) and refuses any other with 400.
    "GET /v1/transactions": (_call, url) =>
      ["25", "50", "100"].includes(url.searchParams.get("pageSize") ?? "25")
        ? typeof tx === "function"
          ? tx()
          : tx
        : problem(400, "VALIDATION_FAILED"),
    "GET /v1/category-rule-derivations": { status: 200, body: { items: [], pending } },
  });
  renderAt(PATH, fake.client);
  return fake;
}

vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetReviewCount();
});

describe("BUD-14@main-flows / BUD-21@main-flows / IMP-08@main-flows: «Правила» header and empty state", () => {
  it("BUD-14@main-flows AC11: with 50 skipped rules the header says «Навчити з історії · 50» and has no upload-file action", async () => {
    open([RULE], 5, 50);
    expect(await screen.findByText("Навчити з історії · 50")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Завантажити файл історії" })).toBeNull();
  });

  it("BUD-21@main-flows FR2: the header of «Правила категорій» has no history-file upload action", async () => {
    open([RULE], 5);
    await screen.findByRole("button", { name: "Нове правило" });
    expect(screen.queryByText("Завантажити файл історії")).toBeNull();
  });

  it("BUD-14@main-flows AC13: a space without transactions → empty state with «Додати дані з файлів» and «Нове правило»", async () => {
    const a = open([], 0);
    const empty = (await screen.findByText("Правил ще немає")).closest("section")!;
    const add = await within(empty).findByRole("link", { name: "Додати дані з файлів" });
    expect(add.getAttribute("href")).toBe("#/import");
    expect(within(empty).getByRole("button", { name: "Нове правило" })).toBeTruthy();
    expect(a.calls.some((c) => c.method === "GET" && c.path === "/v1/transactions")).toBe(true);
  });

  it("IMP-08@main-flows FR1: the empty state of the rules is an entry of the one import wizard", async () => {
    open([], 0);
    const empty = (await screen.findByText("Правил ще немає")).closest("section")!;
    const add = await within(empty).findByRole("link", { name: "Додати дані з файлів" });
    await waitFor(() => expect(add.getAttribute("href")).toBe("#/import"));
  });

  /** Lets the answered count reach the screen before asserting what it must not show. */
  const settle = (a: ReturnType<typeof open>) =>
    waitFor(() =>
      expect(a.calls.some((c) => c.method === "GET" && c.path === "/v1/transactions")).toBe(true),
    ).then(() => act(() => new Promise((r) => setTimeout(r, 20))));

  it("IMP-08@main-flows FR1: with transactions in the space and no rules the empty state has no import entry, only «Нове правило»", async () => {
    const a = open([], 5);
    const empty = (await screen.findByText("Правил ще немає")).closest("section")!;
    await settle(a);
    expect(within(empty).queryByRole("link", { name: "Додати дані з файлів" })).toBeNull();
    expect(within(empty).getByRole("button", { name: "Нове правило" })).toBeTruthy();
  });

  it("BUD-14@main-flows AC13: while the transaction count is loading, and when it fails, the empty state offers only «Нове правило»", async () => {
    let answer: (r: Reply) => void = () => undefined;
    open([], () => new Promise<Reply>((r) => (answer = r)));
    const empty = (await screen.findByText("Правил ще немає")).closest("section")!;
    expect(within(empty).queryByRole("link", { name: "Додати дані з файлів" })).toBeNull();
    expect(within(empty).getByRole("button", { name: "Нове правило" })).toBeTruthy();
    await act(async () => answer(problem(500, "INTERNAL")));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(within(empty).queryByRole("link", { name: "Додати дані з файлів" })).toBeNull();
    expect(within(empty).getByRole("button", { name: "Нове правило" })).toBeTruthy();
  });

  it("UX-09@poc FR 14, ux-guide 11.9: empty rules in an empty space — the header does not repeat the upload entry", async () => {
    open([], 0);
    const empty = (await screen.findByText("Правил ще немає")).closest("section")!;
    await within(empty).findByRole("link", { name: "Додати дані з файлів" });
    await waitFor(() =>
      expect(screen.getAllByRole("link", { name: "Додати дані з файлів" })).toHaveLength(1),
    );
    // Not a duplicate of the empty state: it stays.
    expect(screen.getByRole("button", { name: "Нова транзакція" })).toBeTruthy();
  });

  it("UX-09@poc FR 14: empty rules with transactions — the header keeps «Додати дані з файлів»", async () => {
    const a = open([], 5);
    await screen.findByText("Правил ще немає");
    await settle(a);
    expect(screen.getAllByRole("link", { name: "Додати дані з файлів" })).toHaveLength(1);
  });
});
