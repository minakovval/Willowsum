import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { endSession } from "../auth/session.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * FIN-03@poc FR 43 on S-046 «Транзакції»: a search that found nothing shows the rows of the corrected query and says so.
 * The fake API answers by the query it receives, as the server does. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const eur = (amount: string) => ({ amount, currency: "EUR" });
const none = {
  total: null,
  converted: false,
  approximate: false,
  nearestRateCount: 0,
  partial: false,
  noRateCount: 0,
};
const ROW = {
  id: "00000000-0000-4000-8000-000000000101",
  accountId: ACC,
  amount: eur("-10.00"),
  type: "expense",
  date: "2026-10-14",
  counterparty: "Сільпо",
  description: null,
  status: "posted",
  source: "manual",
  hidden: false,
  split: null,
  categoryId: null,
  transfer: null,
  mergedInto: null,
  mergedDuplicates: [],
  note: null,
  tags: [],
  review: null,
  version: 1,
  recordedAt: "2026-10-14T09:14:00Z",
};

/** «Сільпо» is found; «Сільппо» is not and has a correction; anything else has neither. */
function listReply(_call: Call, url: URL, total = 1): Reply {
  const search = (url.searchParams.get("filter") ?? "").replace(/^search\.has:/, "");
  const items = search === "" || search === "Сільпо" ? [ROW] : [];
  return {
    status: 200,
    body: {
      items,
      page: 1,
      pageSize: 25,
      count: items.length === 0 ? 0 : total,
      correctedSearch: search === "Сільппо" ? "Сільпо" : null,
      from: items.length,
      to: items.length,
      summary: { currency: "EUR", income: none, expense: none, difference: none },
    },
  };
}

/** `total` is the count by the filter, when it is more than the rows of the page. */
function open(total = 1) {
  const searches: string[] = [];
  const api = fakeApi({
    "GET /v1/transactions": (call: Call, url: URL) => {
      searches.push(url.searchParams.get("filter") ?? "");
      return listReply(call, url, total);
    },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
    "GET /v1/transaction-review": { status: 200, body: { count: 0 } },
    "GET /v1/transfer-proposals": { status: 200, body: { items: [], count: 0, more: false } },
    "GET /v1/merchants": { status: 200, body: { items: [] } },
  });
  renderAt("#/money/transactions", api.client);
  return { api, searches };
}

const field = () => screen.getByRole("searchbox", { name: "Пошук транзакцій" }) as HTMLInputElement;
const type = async (value: string) => {
  await screen.findByRole("link", { name: /^Сільпо,/ });
  fireEvent.change(field(), { target: { value } });
};

beforeEach(() => {
  installMatchMedia();
  localStorage.clear();
  sessionStorage.clear();
  endSession("signed-out");
  resetNavigationSession();
  resetAuthState();
});
afterEach(cleanup);

describe("FIN-03@poc FR 43: «Транзакції», a search with a typo", () => {
  it("FIN-03@poc AC38: the rows of the corrected query, one line naming both, the field keeps the typed text", async () => {
    const { searches } = open();
    await type("Сільппо");
    const line = await screen.findByText(
      "За запитом «Сільппо» нічого не знайдено. Показано результати для «Сільпо».",
    );
    expect(screen.getByRole("link", { name: /^Сільпо,/ })).toBeTruthy();
    expect(field().value).toBe("Сільппо");
    expect(searches.slice(-2)).toEqual(["search.has:Сільппо", "search.has:Сільпо"]);
    fireEvent.click(within(line.parentElement!).getByRole("button", { name: "Скинути пошук" }));
    // until the whole list is there the old rows stay, and the line still names the search they answer
    expect(line.textContent).toBe(
      "За запитом «Сільппо» нічого не знайдено. Показано результати для «Сільпо».",
    );
    await waitFor(() => expect(searches.at(-1)).toBe(""));
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    await waitFor(() => expect(screen.queryByText(/Показано результати для/)).toBeNull());
  });

  it("FIN-03@poc AC38: a search that finds rows asks once and shows no line", async () => {
    const { searches } = open();
    await type("Сільпо");
    await waitFor(() => expect(searches.at(-1)).toBe("search.has:Сільпо"));
    expect(screen.queryByText(/Показано результати для/)).toBeNull();
    expect(searches).toEqual(["", "search.has:Сільпо"]);
  });

  it("FIN-03@poc FR 43: «усі за фільтром» after a correction means the rows on screen, not the typed text", async () => {
    const { api } = open(2);
    await type("Сільппо");
    await screen.findByText(/Показано результати для «Сільпо»/);
    act(() => screen.getByRole("checkbox", { name: "Вибрати сторінку" }).click());
    const bar = () => screen.getByRole("toolbar", { name: "Дії з вибраними записами" });
    await act(async () =>
      within(bar())
        .getByRole("button", { name: /^Вибрати\sвсі\s2\sза\sфільтром$/ })
        .click(),
    );
    await act(async () => within(bar()).getByRole("button", { name: "Дії з вибраними" }).click());
    await act(async () => screen.getByRole("menuitem", { name: "Підтвердити категорії" }).click());
    await waitFor(() => expect(api.calls.some((c) => c.path === "/v1/bulk-actions/preview")).toBe(true));
    expect(api.calls.find((c) => c.path === "/v1/bulk-actions/preview")!.body).toMatchObject({
      selection: { kind: "filter", filter: ["search.has:Сільпо"], excluded: [] },
    });
  });

  it("FIN-03@poc AC40: without a correction the «Нічого не знайдено» state stays", async () => {
    open();
    await type("zzzz");
    expect(await screen.findByRole("region", { name: "Нічого не знайдено" })).toBeTruthy();
    expect(screen.queryByText(/Показано результати для/)).toBeNull();
  });
});
