import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { colors, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, plain, problem, resetAuthState, SUPPORT_ID, type Reply } from "../auth/testing.tsx";
import { AuthApiProvider } from "../auth/api.ts";
import { resetTracked } from "./bulk.ts";
import { ReviewQueue } from "./ReviewQueue.tsx";
import { resetReviewCount } from "./reviewCount.ts";

/**
 * BUD-12@poc b): a press on a category button of a group — one action that makes the merchant's rule and confirms the
 * group — and its «Відмінити» (FR 14, FR 6, AC8, AC12) on `POST …/merchant-groups/{groupId}/remember` and `POST …/rule-runs/{runId}/undo` of the merged server part. Only `ReviewQueue` is rendered, with a fake API that
 * answers as the server does. Synthetic data only.
 */
const FOOD = "00000000-0000-4000-8000-0000000000c3";
const OTHER = "00000000-0000-4000-8000-0000000000c5";
const ids = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(from + i).padStart(12, "0")}`);

function group(id: string, name: string, count: number, suggested: string | null) {
  return {
    id,
    count,
    counterparty: name.toUpperCase(),
    merchant: { id: "00000000-0000-4000-8000-0000000d0001", initials: name[0]!, intermediary: false, name },
    mixedCategories: false,
    oldest: "2026-10-01",
    suggestedCategoryId: suggested,
    totals: [{ amount: "-100.00", currency: "EUR" }],
  };
}

/** The fixed clock of the tests (no `Date.now()`): every date below is counted from it. */
const NOW = Date.parse("2026-12-11T10:00:00Z");
const FAR_AT = () => new Date(NOW + 24 * 3600_000).toISOString();
function run(n: number, over: Record<string, unknown> = {}, undo: Record<string, unknown> = {}) {
  return {
    id: "run1",
    status: "completed",
    rule: { id: "r1", created: true, removed: null },
    categoryId: FOOD,
    confirmed: n,
    categorized: n,
    restored: null,
    notRestored: null,
    createdAt: "2026-12-11T10:00:00Z",
    undo: { available: true, until: FAR_AT(), ...undo },
    ...over,
  };
}

function space({
  n,
  total,
  remember,
  undoReply,
  mixed = false,
  txs = [] as string[],
}: {
  n: number;
  total: number;
  remember?: Reply | (() => Reply | undefined | Promise<Reply | undefined>);
  undoReply?: Reply;
  mixed?: boolean;
  txs?: string[];
}) {
  const g = { ...group("g-silpo", "Сільпо", n, FOOD), mixedCategories: mixed };
  const state = { groups: [g, group("g-rest", "Нова пошта", total - n, null)], left: total };
  const gone = () => {
    state.groups = state.groups.slice(1);
    state.left -= n;
  };
  const api = fakeApi({
    "GET /v1/categories": {
      status: 200,
      body: {
        groups: [
          {
            id: "grp",
            kind: "expense",
            name: "Витрати",
            categories: [FOOD, OTHER].map((id, i) => ({
              id,
              groupId: "grp",
              systemKey: null,
              kind: "expense",
              name: i ? "Інше" : "Продукти",
              renamed: false,
              icon: "budget",
              color: colors["chart-cat-1"].light,
              iconTone: "white",
              essential: null,
              hidden: false,
              deletable: true,
            })),
          },
        ],
      },
    },
    "GET /v1/transaction-review": () => ({ status: 200, body: { count: state.left } }),
    "GET /v1/transaction-review/merchant-groups": () => ({
      status: 200,
      body: {
        count: state.groups.length,
        items: state.groups,
        page: 1,
        pageSize: 100,
        transactionCount: state.left,
        truncated: false,
        ungrouped: { count: 0, totals: [] },
      },
    }),
    "GET /v1/transaction-review/merchant-groups/g-silpo/explanation": {
      status: 200,
      body: { moreTexts: false, nameSource: "bank_description", texts: [] },
    },
    "GET /v1/transaction-review/merchant-groups/g-silpo/transactions": {
      status: 200,
      body: { items: txs, nextCursor: null },
    },
    "GET /v1/accounts": { status: 200, body: { items: [] } },
    ...Object.fromEntries(
      txs.map((id) => [
        `GET /v1/transactions/${id}`,
        {
          status: 200,
          body: {
            id,
            accountId: "00000000-0000-4000-8000-0000000000a1",
            amount: { amount: "-5.00", currency: "EUR" },
            type: "expense",
            date: "2026-10-01",
            counterparty: "Кава",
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
            review: "queued",
            version: 1,
            recordedAt: "2026-10-30T09:14:00Z",
          },
        },
      ]),
    ),
    "POST /v1/bulk-actions": (call) => ({
      status: 201,
      body: {
        id: "b1",
        action: (call.body as { action: string }).action,
        status: "completed",
        total: 1,
        processed: 1,
        changed: 1,
        skipped: [],
        undo: { available: true, until: FAR_AT() },
      },
    }),
    "POST /v1/transaction-review/merchant-groups/g-silpo/remember": async () => {
      const reply = (typeof remember === "function" ? await remember() : remember) ?? {
        status: 201,
        body: run(n),
      };
      if (reply !== "network" && reply.status === 201) gone();
      return reply;
    },
    "POST /v1/transaction-review/rule-runs/run1/undo":
      undoReply ??
      (() => {
        state.groups = [g, ...state.groups];
        state.left += n;
        return {
          status: 200,
          body: run(n, {
            status: "undone",
            restored: n,
            notRestored: 0,
            rule: { id: "r1", created: true, removed: true },
          }),
        };
      }),
  });
  return { api, state };
}

const progress = () => plain(document.querySelector(".ws-progress-text")?.textContent);
const rememberCalls = (api: ReturnType<typeof fakeApi>) =>
  api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/remember"));
const undoCalls = (api: ReturnType<typeof fakeApi>) =>
  api.calls.filter((c) => c.method === "POST" && c.path.endsWith("/rule-runs/run1/undo"));
/** The text of the toast without the label of its action button. */
const toastText = () => {
  const toast = document.querySelector(".ws-toast")!.cloneNode(true) as HTMLElement;
  toast.querySelectorAll("button").forEach((b) => b.remove());
  return plain(toast.textContent);
};

function open(api: ReturnType<typeof fakeApi>, locale: "uk" | "en" = "uk") {
  return render(
    <I18nProvider initialLocale={locale}>
      <HideAmountsProvider initialHidden={false}>
        <AuthApiProvider value={api.client}>
          <h1>Розбір</h1>
          <ReviewQueue />
        </AuthApiProvider>
      </HideAmountsProvider>
    </I18nProvider>,
  );
}
const CHOICE = "Продукти для «Сільпо»";
const choice = () => screen.findByRole("button", { name: CHOICE });
async function remember() {
  const button = await choice();
  await act(async () => button.click());
  await waitFor(() => expect(document.querySelector(".ws-toast")).not.toBeNull());
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetTracked();
  resetReviewCount();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("BUD-12@poc b): a category button of a group makes the rule and confirms", () => {
  it("BUD-12@poc AC8: a press on «Продукти» in the row «Сільпо» sends the suggested category, the toast says 18 confirmed, the queue refreshes: progress «18 з 103 · лишилось 85»", async () => {
    const { api } = space({ n: 18, total: 103 });
    open(api);
    await remember();
    expect(rememberCalls(api)).toHaveLength(1);
    expect(rememberCalls(api)[0]!.body).toEqual({ categoryId: FOOD });
    expect(toastText()).toBe("Запам’ятано: Сільпо → Продукти. Підтверджено 18 транзакцій");
    await waitFor(() => expect(progress()).toBe("18 з 103 · лишилось 85"));
    // The queue was read again: the group is gone.
    await waitFor(() => expect(screen.queryByText("Сільпо")).toBeNull());
  });

  it("BUD-12@poc FR 14: the count in the toast is the `confirmed` of the API, not the size of the group on the screen", async () => {
    const { api } = space({ n: 18, total: 103, remember: { status: 201, body: run(11) } });
    open(api);
    await remember();
    expect(toastText()).toContain("Підтверджено 11 транзакцій");
  });

  it("BUD-12@poc FR 14: with a transaction of the group switched off the press takes only the flagged ones, by the bulk actions, and makes no rule", async () => {
    const [off, on] = ids(900, 2);
    const { api } = space({ n: 2, total: 103, txs: [off!, on!] });
    open(api);
    const row = await screen.findByRole("button", { name: "Розгорнути групу «Сільпо»" });
    await act(async () => row.click());
    const flags = await screen.findAllByRole("checkbox", { name: "Підтвердити разом з групою: Кава" });
    await act(async () => flags[0]!.click());
    screen.getByText("Позначено 1 із 2. Категорію отримають лише вони, правило не створиться.");
    await act(async () => (await choice()).click());
    await waitFor(() => expect(document.querySelector(".ws-toast")).not.toBeNull());
    expect(rememberCalls(api)).toHaveLength(0);
    const bulk = api.calls.filter((c) => c.method === "POST" && c.path === "/v1/bulk-actions");
    expect(bulk.map((c) => c.body)).toEqual([
      expect.objectContaining({
        action: "transactions.confirm-category",
        selection: { kind: "ids", ids: [on] },
      }),
    ]);
    expect(toastText()).not.toContain("правило");
  });

  it("BUD-12@poc AC12: «Відмінити» of the toast calls undo of the run, the 18 are back in the queue, progress shows the previous values", async () => {
    const { api } = space({ n: 18, total: 103 });
    open(api);
    await remember();
    await act(async () => screen.getByRole("button", { name: "Відмінити" }).click());
    await waitFor(() => expect(progress()).toBe("0 з 103 · лишилось 103"));
    expect(undoCalls(api)).toHaveLength(1);
    expect(toastText()).toBe("Відмінено: 18 транзакцій знову в черзі, правило прибрано");
    await screen.findByRole("button", { name: /групу «Сільпо»/ });
  });

  it("BUD-12@poc AC12: when the API says `undo.available` = ні, the toast has no «Відмінити»", async () => {
    const { api } = space({
      n: 18,
      total: 103,
      remember: { status: 201, body: run(18, {}, { available: false }) },
    });
    open(api);
    await remember();
    expect(toastText()).toContain("Підтверджено 18 транзакцій");
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
  });

  it("BUD-12@poc FR 6: after `undo.until` «Відмінити» calls nothing and «Дію не виконано» shows; progress stays", async () => {
    const { api } = space({
      n: 18,
      total: 103,
      remember: { status: 201, body: run(18, {}, { until: new Date(NOW + 60_000).toISOString() }) },
    });
    open(api);
    await remember();
    vi.setSystemTime(NOW + 25 * 3600_000);
    await act(async () => screen.getByRole("button", { name: "Відмінити" }).click());
    await waitFor(() => expect(toastText()).toContain("Дію не виконано"));
    expect(undoCalls(api)).toHaveLength(0);
    expect(progress()).toBe("18 з 103 · лишилось 85");
  });

  it("BUD-12@poc FR 6: when the API refuses «Відмінити» (409 RULE_RUN_UNDO_EXPIRED) the error pattern shows with its code and progress stays", async () => {
    const { api } = space({ n: 18, total: 103, undoReply: problem(409, "RULE_RUN_UNDO_EXPIRED") });
    open(api);
    await remember();
    await act(async () => screen.getByRole("button", { name: "Відмінити" }).click());
    await waitFor(() => expect(toastText()).toContain(`Дію не виконано · Код: ${SUPPORT_ID}`));
    expect(progress()).toBe("18 з 103 · лишилось 85");
  });

  it("BUD-12@poc FR 6: when «Відмінити» fails on the network the error toast shows and nothing comes back", async () => {
    const { api } = space({ n: 18, total: 103, undoReply: "network" });
    open(api);
    await remember();
    await act(async () => screen.getByRole("button", { name: "Відмінити" }).click());
    await waitFor(() => expect(toastText()).toBe("Дію не виконано"));
    expect(progress()).toBe("18 з 103 · лишилось 85");
  });

  it("BUD-12@poc FR 6: «не відновлено» of the API is told in the toast after «Відмінити»", async () => {
    const { api } = space({
      n: 18,
      total: 103,
      undoReply: { status: 200, body: run(18, { status: "undone", restored: 15, notRestored: 3 }) },
    });
    open(api);
    await remember();
    await act(async () => screen.getByRole("button", { name: "Відмінити" }).click());
    await waitFor(() => expect(toastText()).toBe("Відмінено: 15 транзакцій знову в черзі, не відновлено 3"));
  });

  it("BUD-12@poc «Стани інтерфейсу»: when the press on a category fails the error shows in the group, there is no toast and no change in progress, and a retry works", async () => {
    let first = true;
    const { api } = space({
      n: 18,
      total: 103,
      remember: () => {
        if (!first) return undefined;
        first = false;
        return problem(422, "VALIDATION_FAILED");
      },
    });
    open(api);
    const button = await choice();
    await act(async () => button.click());
    await screen.findByText(`Дію не виконано · Код: ${SUPPORT_ID}`);
    expect(document.querySelector(".ws-toast")).toBeNull();
    expect(progress()).toBe("0 з 103 · лишилось 103");
    await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
    await act(async () => button.click());
    await waitFor(() => expect(toastText()).toContain("Підтверджено 18 транзакцій"));
    expect(rememberCalls(api)).toHaveLength(2);
  });

  it("BUD-12@poc «Стани інтерфейсу»: when the press on a category fails on the network the error shows in the group and no toast", async () => {
    const { api } = space({ n: 18, total: 103, remember: "network" });
    open(api);
    const button = await choice();
    await act(async () => button.click());
    await screen.findByText("Дію не виконано");
    expect(document.querySelector(".ws-toast")).toBeNull();
  });

  it("BUD-12@poc FR 14: a double click while the request is pending sends one request", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { api } = space({
      n: 18,
      total: 103,
      remember: async () => {
        await gate;
        return undefined;
      },
    });
    open(api);
    const button = await choice();
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(rememberCalls(api)).toHaveLength(1));
    await act(async () => release());
    await waitFor(() => expect(document.querySelector(".ws-toast")).not.toBeNull());
    expect(rememberCalls(api)).toHaveLength(1);
  });

  it("BUD-12@poc FR 6: pressing «Відмінити» closes the toast and the focus does not stay on the removed toast", async () => {
    const { api } = space({ n: 18, total: 103 });
    open(api);
    await remember();
    const undo = screen.getByRole("button", { name: "Відмінити" });
    undo.focus();
    await act(async () => undo.click());
    await waitFor(() => expect(undoCalls(api)).toHaveLength(1));
    const active = document.activeElement;
    expect(active).not.toBeNull();
    expect(active).toBe(document.querySelector("h1"));
  });

  it("BUD-12@poc FR 14: Ctrl+Z reaches «Відмінити» of the toast like the other undo toasts", async () => {
    const { api } = space({ n: 18, total: 103 });
    open(api);
    await remember();
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
    });
    await waitFor(() => expect(undoCalls(api)).toHaveLength(1));
  });

  it("BUD-12@poc FR 14: the texts are in English too (the action, the toast and its «Undo», ux-guide 7.5)", async () => {
    const { api } = space({ n: 18, total: 103 });
    open(api, "en");
    const action = await screen.findByRole("button", { name: "Продукти for “Сільпо”" });
    screen.getByRole("button", { name: "Other category for “Сільпо”" });
    await act(async () => action.click());
    await waitFor(() => expect(document.querySelector(".ws-toast")).not.toBeNull());
    expect(toastText()).toBe("Remembered: Сільпо → Продукти. Confirmed 18 transactions");
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });
});
