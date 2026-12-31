import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { endSession, SESSION_END_KEY, SIGNED_IN_KEY } from "../auth/session.ts";
import { fakeApi, renderAt, resetAuthState, TEST_SPACE, type Reply } from "../auth/testing.tsx";
import { announceAutoRule, undoAutoRule, type MadeRule } from "./autoRule.ts";
import { AutoRuleToast } from "./AutoRuleToast.tsx";
import type { DetailData } from "./detail.ts";
import { Card } from "./TransactionDetailPage.tsx";

/**
 * BUD-14@poc FR 20 with ACC-04@poc AC3, FR 3 (security review of #2903): «Створено правило: <мерчант> → <категорія>» is
 * the ended session's data and is never shown to the next account of this browser. Synthetic data only.
 */
const TX = "00000000-0000-4000-8000-0000000000aa";
const HOME = "00000000-0000-4000-8000-0000000000c2";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const MERCHANT = "Синтетична крамниця";
const MADE = {
  result: "created",
  ruleId: "00000000-0000-4000-8000-0000000000e1",
  change: {
    version: 1,
    merchant: MERCHANT,
    categoryId: FOOD,
    previousCategoryId: null,
    previousEnabled: null,
  },
} as MadeRule;
const SESSION_OK: Reply = { status: 200, body: { name: "Олена", email: "olena@example.com" } };
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const header = () => document.querySelector<HTMLElement>(".ws-header")!;
const toast = () => document.querySelector(".ws-toast")?.textContent ?? "";

vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  announceAutoRule(null);
  localStorage.setItem(SIGNED_IN_KEY, "1");
});

/** The app shows the message, the session ends as `end` does it, and the app's page is opened again in this tab. */
async function reopenedAfter(end: () => void) {
  const { client } = fakeApi({
    "GET /v1/session": SESSION_OK,
    "DELETE /v1/session": { status: 200, body: { status: "signed-out" } },
  });
  renderAt("#/planning/budget", client);
  await waitFor(() => within(header()).getByText(TEST_SPACE.name));
  act(() => announceAutoRule({ kind: "made", rule: MADE, category: "Продукти" }));
  expect(toast()).toContain(MERCHANT);
  end();
  await waitFor(() => expect(heading()).toBe("Вхід"));
  act(() => {
    window.location.hash = "#/planning/budget";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  await waitFor(() => expect(header()).toBeTruthy());
}

describe("BUD-14@poc FR 20, SEC: the message of a rule ends with the session", () => {
  it("BUD-14@poc FR 20, SEC: after «Вийти» the next session in this tab does not see the merchant of the last one", async () => {
    await reopenedAfter(() => {
      act(() =>
        within(header())
          .getByRole("button", { name: /Меню профілю/ })
          .click(),
      );
      act(() => screen.getByRole("menuitem", { name: "Вийти" }).click());
    });
    expect(toast()).not.toContain(MERCHANT);
  });

  it("BUD-14@poc FR 20, SEC: a sign-out in another tab drops the message here too", async () => {
    await reopenedAfter(() => {
      const newValue = JSON.stringify({ reason: "signed-out", at: Date.now() });
      act(() => {
        window.dispatchEvent(new StorageEvent("storage", { key: SESSION_END_KEY, newValue }));
      });
    });
    expect(toast()).not.toContain(MERCHANT);
  });

  it("BUD-14@poc FR 20, SEC: a category saved while the session ends tells the next session nothing", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const category = (id: string, name: string) => ({
      id,
      groupId: "g1",
      systemKey: null,
      kind: "expense",
      name,
      renamed: false,
      icon: "budget",
      color: colors["chart-cat-1"].light,
      iconTone: "white",
      essential: null,
      hidden: false,
      deletable: true,
    });
    const api = fakeApi({
      "GET /v1/categories": {
        status: 200,
        body: {
          groups: [
            {
              id: "g1",
              systemKey: null,
              kind: "expense",
              name: "Витрати",
              renamed: false,
              tone: colors["chart-cat-1"].light,
              categories: [category(HOME, "Дім"), category(FOOD, "Продукти")],
            },
          ],
        },
      },
      "GET /v1/category-rules": { status: 200, body: { items: [], hasFileCategories: false } },
      [`PUT /v1/transactions/${TX}/category`]: {
        status: 200,
        body: { transactionId: TX, categoryId: FOOD, source: "manual", autoRule: MADE },
      },
    });
    const send = api.client.PUT;
    let answered = false;
    api.client.PUT = (async (...args: unknown[]) => {
      const result = await (send as (...a: unknown[]) => Promise<unknown>)(...args);
      await held;
      answered = true;
      return result;
    }) as unknown as typeof send;
    const data = {
      transaction: {
        id: TX,
        accountId: "00000000-0000-4000-8000-000000000001",
        amount: { amount: "-240.00", currency: "EUR" },
        type: "expense",
        date: "2026-10-01",
        counterparty: MERCHANT,
        description: null,
        status: "posted",
        source: "import",
        hidden: false,
        split: null,
        transfer: null,
        mergedInto: null,
        mergedDuplicates: [],
        note: null,
        tags: [],
        review: null,
        version: 1,
        recordedAt: "2026-10-30T09:14:00Z",
      },
      category: { name: "Дім", tone: 1 },
      categoryId: HOME,
      categorySource: "dictionary",
      account: "Поточний ··4417",
      possibleDuplicate: false,
      names: new Map(),
      splitCategories: [],
      rulesOn: true,
    } as unknown as DetailData;
    const page = (card: boolean) => (
      <I18nProvider initialLocale="uk">
        <HideAmountsProvider initialHidden={false}>
          <AuthApiProvider value={api.client}>
            {card ? <Card data={data} reload={() => undefined} replace={() => undefined} /> : null}
            <AutoRuleToast />
          </AuthApiProvider>
        </HideAmountsProvider>
      </I18nProvider>
    );
    const view = render(page(true));
    fireEvent.click(screen.getByRole("button", { name: "Змінити категорію" }));
    const dialog = await screen.findByRole("dialog", { name: "Змінити категорію" });
    fireEvent.click(
      await waitFor(() => {
        const trigger = dialog.querySelector<HTMLElement>("button[aria-haspopup]");
        expect(trigger).toBeTruthy();
        return trigger!;
      }),
    );
    fireEvent.click(await screen.findByRole("option", { name: /Продукти/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "PUT")).toBe(true));
    act(() => endSession("signed-out"));
    view.rerender(page(false));
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(answered).toBe(true);
    expect(toast()).not.toContain(MERCHANT);
  });

  it("BUD-14@poc AC31, SEC: «Відмінити» of a created rule names the version it made, so a later edit is not deleted", async () => {
    let version: string | null = null;
    const api = fakeApi({
      [`DELETE /v1/category-rules/${MADE.ruleId}`]: (_call, url) => {
        version = url.searchParams.get("ifVersion");
        return { status: 409, body: { code: "VERSION_CONFLICT" } };
      },
    });
    expect(await undoAutoRule(api.client, MADE)).toBe(false);
    expect(version).toBe("1");
  });
});
