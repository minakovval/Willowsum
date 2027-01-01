import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, problem, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { Card } from "./TransactionDetailPage.tsx";
import type { DetailData } from "./detail.ts";

/**
 * FLW-41@poc FR 1, FR 2 (BUD-14@poc FR 2, FR 3, AC1, AC16) in S-047 «Деталь транзакції»: the merchant with initials and
 * «Оригінальний опис: …»; «Перейменувати отримувача / платника», «Об'єднати з іншим», «Роз'єднати». The card with the fake API; synthetic data.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const TX = "00000000-0000-4000-8000-0000000000aa";
const M1 = "00000000-0000-4000-8000-0000000000b1";
const M2 = "00000000-0000-4000-8000-0000000000b2";

function detail(counterparty: string): DetailData {
  return {
    transaction: {
      id: TX,
      accountId: ACC,
      amount: { amount: "-240.00", currency: "EUR" },
      type: "expense",
      date: "2026-03-01",
      counterparty,
      description: null,
      status: "posted",
      source: "imported",
      hidden: false,
      split: null,
      transfer: null,
      mergedInto: null,
      mergedDuplicates: [],
      note: null,
      tags: [],
      review: null,
      version: 1,
      recordedAt: "2026-03-01T09:14:00Z",
    },
    category: { name: "Продукти", tone: 1 },
    categorySource: "none",
    account: "Поточний ··4417",
    possibleDuplicate: false,
    names: new Map(),
    splitCategories: [],
  } as unknown as DetailData;
}

const merchant = (id: string, name: string, initials: string, mergedInto: string | null = null) => ({
  id,
  name,
  initials,
  intermediary: false,
  mergedInto,
});

interface State {
  name: string;
  original: string;
  joined: boolean;
  channel: string | null;
}

function show(state: State, over: Record<string, (c: Call) => Reply> = {}) {
  const fake = fakeApi({
    [`GET /v1/transactions/${TX}/merchant`]: () => ({
      status: 200,
      body: {
        transactionId: TX,
        originalDescription: state.original,
        channel: state.channel,
        merchant: merchant(M1, state.name, state.name.slice(0, 2).toUpperCase()),
        joinedFrom: state.joined ? merchant(M2, "Starbucks Coffee", "SC", M1) : null,
      },
    }),
    "GET /v1/merchants": () => ({
      status: 200,
      body: {
        items: [
          { ...merchant(M1, state.name, "ST"), transactionCount: 3 },
          { ...merchant(M2, "Starbucks Coffee", "SC"), transactionCount: 18 },
        ],
      },
    }),
    ...over,
  });
  render(
    <I18nProvider initialLocale="uk">
      <HideAmountsProvider>
        <AuthApiProvider value={fake.client}>
          <Card data={detail(state.original)} reload={() => undefined} replace={() => undefined} />
        </AuthApiProvider>
      </HideAmountsProvider>
    </I18nProvider>,
  );
  return fake;
}

vi.setConfig({ testTimeout: 20000 });

/** Owner 2026-12-10: the pencil next to the name; the scope «В усіх» renames the merchant for the space. */
async function renameDialog() {
  fireEvent.click(await screen.findByRole("button", { name: "Змінити отримувача" }));
  const dialog = await screen.findByRole("dialog", { name: "Змінити отримувача" });
  fireEvent.click(await within(dialog).findByRole("radio", { name: /^У всіх/ }));
  return dialog;
}
async function menuItem(name: string) {
  if (!screen.queryByRole("menu")) fireEvent.click(await screen.findByRole("button", { name: "Ще дії" }));
  return screen.findByRole("menuitem", { name });
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("FLW-41@poc FR 1: the merchant and «Оригінальний опис» in the details", () => {
  it("FLW-41@poc FR 1, AC6: «Сільпо» with initials (BUD-14@poc FR 2); the header holds no «Оригінальний опис» row — the bank description is shown once, in «З виписки» (owner 2026-12-10)", async () => {
    show({ name: "Сільпо", original: "SILPO 1234", joined: false, channel: null });
    const heading = await screen.findByRole("heading", { level: 1, name: "Сільпо" });
    expect(screen.queryByText(/Оригінальний опис/)).toBeNull();
    expect(heading.textContent).toBe("Сільпо");
    // The grey disc with the initials, no logo (BUD-14@poc FR 2).
    expect(document.querySelector(".ws-tx-logo")?.textContent).toBe("СІ");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("FLW-41@poc FR 1: «Канал: PayPal» is shown only when the description has a channel (BUD-14@poc AC10)", async () => {
    show({ name: "Spotify", original: "PAYPAL *SPOTIFY 35314369001", joined: false, channel: "PayPal" });
    expect(await screen.findByText("Канал: PayPal")).toBeTruthy();
  });

  it("FLW-41@poc FR 1: when the merchants are off or unreadable the card keeps the counterparty and no merchant actions", async () => {
    show(
      { name: "x", original: "SILPO 1234", joined: false, channel: null },
      { [`GET /v1/transactions/${TX}/merchant`]: () => ({ status: 404 }) },
    );
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("SILPO 1234"));
    fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
    expect(screen.queryByRole("menuitem", { name: "Об’єднати отримувача з іншим" })).toBeNull();
    expect(screen.queryByText(/Оригінальний опис/)).toBeNull();
  });
});

describe("FLW-41@poc FR 2: the pencil «Змінити отримувача», «Об'єднати мерчанта з іншим», «Роз'єднати» in «…»", () => {
  it("FLW-41@poc FR 2: «Перейменувати отримувача / платника» sends the new name for the space and the details show it with the original description unchanged (BUD-14@poc FR 3)", async () => {
    const state: State = { name: "SILPO", original: "SILPO 1234", joined: false, channel: null };
    const fake = show(state, {
      [`PATCH /v1/merchants/${M1}`]: (c) => {
        state.name = (c.body as { name: string }).name;
        return { status: 200, body: merchant(M1, state.name, "СІ") };
      },
    });
    const dialog = await renameDialog();
    const field = within(dialog).getByRole("textbox", { name: /Назва/ });
    fireEvent.change(field, { target: { value: "  Сільпо " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Сільпо"));
    expect(fake.calls.find((c) => c.method === "PATCH")?.body).toEqual({ name: "Сільпо" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("FLW-41@poc FR 2: an empty name is refused before any request; a refused save keeps the dialog open", async () => {
    const fake = show(
      { name: "SILPO", original: "SILPO 1234", joined: false, channel: null },
      { [`PATCH /v1/merchants/${M1}`]: () => problem(500, "INTERNAL") },
    );
    const dialog = await renameDialog();
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва/ }), {
      target: { value: "  " },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await within(dialog).findByText("Назва — один рядок до 100 символів.")).toBeTruthy();
    expect(fake.calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва/ }), {
      target: { value: "Сільпо" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await within(dialog).findByText(/Не вдалося виконати запит: причина на нашому боці/)).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "Змінити отримувача" })).toBeTruthy();
  });

  it("FLW-41@poc FR 2: «Об'єднати з іншим» «Starbucks Coffee» — the merchant of the body joins the shown one, and «Роз'єднати» is offered (BUD-14@poc AC1)", async () => {
    const state: State = {
      name: "Starbucks",
      original: "SUMUP *STARBUCKS 1234 MADRID ES",
      joined: false,
      channel: null,
    };
    const fake = show(state, {
      [`POST /v1/merchants/${M1}/merge`]: () => {
        state.joined = true;
        return { status: 200, body: merchant(M1, "Starbucks", "ST") };
      },
    });
    fireEvent.click(await menuItem("Об’єднати отримувача з іншим"));
    const dialog = await screen.findByRole("dialog", { name: "Об’єднати «Starbucks» з…" });
    // The merchant itself is not offered.
    await within(dialog).findByText("Starbucks Coffee");
    expect(within(dialog).queryByText("Транзакцій: 3")).toBeNull();
    expect(within(dialog).getByText("Транзакцій: 18")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    expect(await within(dialog).findByText("Оберіть отримувача / платника.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Starbucks Coffee/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    await waitFor(() =>
      expect(fake.calls.find((c) => c.method === "POST")?.body).toEqual({ merchantId: M2 }),
    );
    expect(await menuItem("Роз’єднати")).toBeTruthy();
  });

  it("FLW-41@poc FR 2: «Роз'єднати» unmerges the description that joined and the button goes away (BUD-14@poc AC16)", async () => {
    const state: State = { name: "Starbucks", original: "STARBUCKS 1", joined: true, channel: null };
    const fake = show(state, {
      [`POST /v1/merchants/${M2}/unmerge`]: () => {
        state.joined = false;
        return { status: 200, body: merchant(M2, "Starbucks Coffee", "SC") };
      },
    });
    fireEvent.click(await menuItem("Роз’єднати"));
    await waitFor(() => expect(fake.calls.filter((c) => c.path.endsWith("/unmerge"))).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Ще дії" }));
    expect(screen.queryByRole("menuitem", { name: "Роз’єднати" })).toBeNull();
    expect(fake.calls.filter((c) => c.path.endsWith("/unmerge"))).toHaveLength(1);
  });

  it("FLW-41@poc FR 2: a refused unmerge is said, not hidden", async () => {
    show(
      { name: "Starbucks", original: "STARBUCKS 1", joined: true, channel: null },
      { [`POST /v1/merchants/${M2}/unmerge`]: () => problem(403, "FORBIDDEN") },
    );
    fireEvent.click(await menuItem("Роз’єднати"));
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Не вдалося роз’єднати отримувачів \/ платників/,
    );
  });
});
