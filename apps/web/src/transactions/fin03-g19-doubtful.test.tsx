import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, resetAuthState, type Reply } from "../auth/testing.tsx";
import { DoubtfulPairs } from "./DoubtfulPairs.tsx";

/**
 * G19 (FIN-03@main-flows FR 5, AC3, AC4): the doubtful pairs «Можливий дубль» at the top of «До розбору», with
 * «Об'єднати» and «Не дубль» on the merged G5 server part. The fake API answers as the server does. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";
const eur = (amount: string) => ({ amount, currency: "EUR" });

const pair = (over: Record<string, unknown> = {}) => ({
  first: { transactionId: A, accountId: ACC, amount: eur("-9.99"), date: "2025-10-05" },
  second: { transactionId: B, accountId: ACC, amount: eur("-10.99"), date: "2025-10-05" },
  reason: "amount",
  amountDifference: eur("1.00"),
  ...over,
});

function space(over: Record<string, Reply | (() => Reply)> = {}, pairs = [pair()]) {
  const open = { items: [...pairs] };
  const api = fakeApi({
    "GET /v1/duplicate-proposals": () => ({
      status: 200,
      body: { count: open.items.length, items: open.items, more: false },
    }),
    "GET /v1/accounts": {
      status: 200,
      body: { items: [{ id: ACC, name: "Поточний", number: { last4: "4417" } }], nextCursor: null },
    },
    [`POST /v1/transactions/${A}/not-duplicate`]: () => {
      open.items.length = 0;
      return { status: 200, body: {} };
    },
    [`POST /v1/transactions/${A}/merge`]: () => {
      open.items.length = 0;
      return { status: 200, body: {} };
    },
    ...over,
  });
  return api;
}

const show = (api: ReturnType<typeof fakeApi>, locale: "uk" | "en" = "uk") =>
  render(
    <I18nProvider initialLocale={locale}>
      <AuthApiProvider value={api.client}>
        <DoubtfulPairs />
      </AuthApiProvider>
    </I18nProvider>,
  );
const posts = (api: ReturnType<typeof fakeApi>, tail: string) =>
  api.calls.filter((c) => c.method === "POST" && c.path.endsWith(tail));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("FIN-03@main-flows FR 5: «Можливий дубль» pairs in «До розбору»", () => {
  it("FIN-03@main-flows AC3: Spotify −9,99 € and −10,99 € show as «Можливий дубль» with the difference; «Не дубль» sends the pair and the pair leaves", async () => {
    const api = space();
    show(api);
    const card = await screen.findByRole("article", { name: "Можливий дубль" });
    expect(plain(card.textContent)).toContain("−9,99 €");
    expect(plain(card.textContent)).toContain("−10,99 €");
    expect(plain(card.textContent)).toContain("Різниця в сумі 1,00 €");
    expect(screen.getByRole("heading", { name: "Можливі дублі · 1" })).toBeTruthy();
    await act(async () => within(card).getByRole("button", { name: "Не дубль" }).click());
    expect(posts(api, "/not-duplicate")[0]?.body).toEqual({ counterpartId: B });
    await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("FIN-03@main-flows AC4: «Об'єднати» merges the second into the first and the pair leaves the list", async () => {
    const api = space();
    show(api);
    const card = await screen.findByRole("article", { name: "Можливий дубль" });
    await act(async () => within(card).getByRole("button", { name: "Об’єднати" }).click());
    expect(posts(api, "/merge")[0]?.body).toEqual({ duplicateId: B });
    await waitFor(() => expect(screen.queryByRole("article")).toBeNull());
  });

  it("FIN-03@main-flows FR 5: a refused decision says why and keeps the pair; no pairs, or a list that cannot be read, show nothing", async () => {
    const refused = space({
      [`POST /v1/transactions/${A}/merge`]: {
        status: 409,
        body: { type: "about:blank", title: "x", status: 409, code: "TRANSACTION_IN_TRANSFER" },
      },
    });
    show(refused);
    const card = await screen.findByRole("article", { name: "Можливий дубль" });
    await act(async () => within(card).getByRole("button", { name: "Об’єднати" }).click());
    expect((await screen.findByRole("alert")).textContent).toBeTruthy();
    expect(screen.getByRole("article", { name: "Можливий дубль" })).toBeTruthy();
    cleanup();
    const none = space({}, []);
    const { container } = show(none);
    await waitFor(() => expect(none.calls.some((c) => c.path === "/v1/accounts")).toBe(true));
    expect(container.textContent).toBe("");
    cleanup();
    const broken = space({ "GET /v1/duplicate-proposals": { status: 500, body: {} } });
    const again = show(broken);
    await waitFor(() => expect(broken.calls.some((c) => c.path === "/v1/duplicate-proposals")).toBe(true));
    expect(again.container.textContent).toBe("");
  });

  it("FIN-03@main-flows FR 5: both sides of a pair show their text, the description or else the counterparty, so two like pairs are told apart", async () => {
    const api = space({}, [
      pair({
        first: {
          transactionId: A,
          accountId: ACC,
          amount: eur("-9.99"),
          date: "2025-10-05",
          counterparty: null,
          description: "Spotify (таблиця)",
        },
        second: {
          transactionId: B,
          accountId: ACC,
          amount: eur("-10.99"),
          date: "2025-10-05",
          counterparty: "SPOTIFY AB",
          description: null,
        },
      }),
    ]);
    show(api);
    const card = await screen.findByRole("article", { name: "Можливий дубль" });
    expect(within(card).getByText("Spotify (таблиця)")).toBeTruthy();
    expect(within(card).getByText("SPOTIFY AB")).toBeTruthy();
  });

  it("FIN-03@main-flows FR 5: an item without both sides is left out and does not break the list", async () => {
    const api = space({}, [{ reason: "amount" } as unknown as ReturnType<typeof pair>]);
    show(api);
    await waitFor(() => expect(api.calls.some((c) => c.path === "/v1/accounts")).toBe(true));
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });

  it("FIN-03@main-flows FR 5: the texts exist in English", async () => {
    show(space(), "en");
    const card = await screen.findByRole("article", { name: "Possible duplicate" });
    expect(within(card).getByRole("button", { name: "Not a duplicate" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Merge" })).toBeTruthy();
  });
});
