import { screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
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

function open(rules: Rule[], transactions: number, pending = 0) {
  const tx: Reply = { status: 200, body: { items: [], count: transactions, summary: {} } };
  const fake = fakeApi({
    "GET /v1/category-rules": { status: 200, body: { items: rules } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/transactions": tx,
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
});
