import { fireEvent, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { resetReviewCount } from "../transactions/reviewCount.ts";
import type { Rule, Run } from "./api.ts";

/**
 * BUD-14@poc FR 18, AC18–AC19 (wave 2 row 244): the button «Поставити категорії транзакціям без категорії» on S-197
 * «Правила категорій» — the same progress, result and «Відмінити» as FR 7's run. The server's rules (first match,
 * manual categories, 500 at once, the 7 days) are its integration tests. Synthetic data only.
 */
const PATH = "#/money/transactions/rules";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const RULE: Rule = {
  id: "00000000-0000-4000-8000-0000000000e1",
  position: 1,
  conditions: [{ field: "merchant", operator: "equals", value: "Сільпо" }],
  accountIds: [],
  categoryId: FOOD,
  enabled: true,
  needsAttention: null,
  appliedCount: 0,
  tags: [],
  origin: null,
};
const GROUPS = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Щоденне",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [
      {
        id: FOOD,
        groupId: "g1",
        systemKey: null,
        kind: "expense",
        name: "Продукти",
        renamed: false,
        icon: "shapes",
        color: colors["chart-cat-1"].light,
        iconTone: "white",
        essential: null,
        hidden: false,
        deletable: true,
      },
    ],
  },
];
const RUN_ID = "00000000-0000-4000-8000-0000000000f2";
const run = (over: Partial<Run> = {}): Run => ({
  id: RUN_ID,
  derivationId: null,
  status: "completed",
  background: false,
  count: 1,
  processed: 1,
  changed: 1,
  skipped: { manual: 0, file: 0, unavailable: 0, unchanged: 0 },
  truncated: false,
  undo: { available: true, until: "2026-12-08T10:00:00Z", restored: 0, notRestored: 0 },
  createdAt: "2026-12-01T10:00:00Z",
  endedAt: "2026-12-01T10:00:05Z",
  ...over,
});

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);
const APPLY = "POST /v1/category-rules/apply-uncategorized";

function open(over: Record<string, Handler>, rules: Rule[] = [RULE]) {
  const fake = fakeApi({
    "GET /v1/category-rules": { status: 200, body: { items: rules } },
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    ...over,
  });
  renderAt(PATH, fake.client);
  return fake;
}
const button = () => screen.findByRole("button", { name: "Поставити категорії транзакціям без категорії" });
const sent = (a: ReturnType<typeof open>, method: string, path: string) =>
  a.calls.filter((c) => c.method === method && c.path === path);

vi.setConfig({ testTimeout: 20000 });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetReviewCount();
});

describe("BUD-14@poc FR 18: the button on «Правила категорій»", () => {
  it("BUD-14@poc FR 18: the page says what the button does — for existing transactions, by the rules and as at import, with undo for 7 days", async () => {
    open({}, []);
    await button();
    expect(
      screen.getByText(
        /Наявним транзакціям без категорії її ставить кнопка нижче: за правилами, а імпортованим — ще й так, як під час імпорту\. Відмінити можна протягом 7 днів\./,
      ),
    ).toBeTruthy();
  });

  it("BUD-14@poc FR 18 / AC18: the button runs the one operation and the summary names the changed transactions, with «Відмінити»", async () => {
    const a = open({ [APPLY]: { status: 201, body: run() } });
    fireEvent.click(await button());
    expect(await screen.findByText("Транзакції отримали категорію: 1 з 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
    expect(sent(a, "POST", "/v1/category-rules/apply-uncategorized")).toHaveLength(1);
    // Nothing runs without the click.
    expect(sent(a, "POST", "/v1/category-rules/apply-uncategorized")).toHaveLength(1);
  });

  it("BUD-14@poc FR 18 / AC19: beyond 500 the rest goes on in the background — «Оброблено транзакцій: 500 з 1 200» — and ends with its result", async () => {
    const reads: Run[] = [
      run({ status: "completed", background: true, count: 1200, processed: 1200, changed: 1200 }),
    ];
    open({
      [APPLY]: {
        status: 201,
        body: run({ status: "running", background: true, count: 1200, processed: 500, changed: 500 }),
      },
      [`GET /v1/category-rule-bulk-runs/${RUN_ID}`]: () => ({ status: 200, body: reads[0] }),
    });
    fireEvent.click(await button());
    expect(await screen.findByText(/Оброблено транзакцій: 500 з 1\s?200/)).toBeTruthy();
    expect(
      await screen.findByText(/Транзакції отримали категорію: 1\s?200 з 1\s?200/, {}, { timeout: 5000 }),
    ).toBeTruthy();
  }, 10000);

  it("BUD-14@poc FR 18 / AC19: «Відмінити» on this run and its refusal on the 8th day — «Час для відміни минув»", async () => {
    const UNDO = `POST /v1/category-rule-bulk-runs/${RUN_ID}/undo`;
    const a = open({
      [APPLY]: { status: 201, body: run() },
      [UNDO]: () => problem(409, "RULE_RUN_UNDO_EXPIRED"),
    });
    fireEvent.click(await button());
    fireEvent.click(await screen.findByRole("button", { name: "Відмінити" }));
    expect(await screen.findByText("Час для відміни минув")).toBeTruthy();
    expect(sent(a, "POST", `/v1/category-rule-bulk-runs/${RUN_ID}/undo`)).toHaveLength(1);
  });

  it("BUD-14@poc FR 18: no transaction fits — «Нічого не змінено: немає транзакцій без категорії, яким вдалося її підібрати.»; another run in progress and a failure have their own texts", async () => {
    let reply: Reply = { status: 201, body: run({ count: 0, processed: 0, changed: 0 }) };
    open({ [APPLY]: () => reply });
    fireEvent.click(await button());
    expect(
      await screen.findByText(
        "Нічого не змінено: немає транзакцій без категорії, яким вдалося її підібрати.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
    expect(screen.queryByText(/Відмінити можна до/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));

    reply = problem(409, "RULE_RUN_RUNNING");
    fireEvent.click(screen.getByRole("button", { name: "Поставити категорії транзакціям без категорії" }));
    expect(await screen.findByText("Інший запуск ще триває. Зачекайте його завершення.")).toBeTruthy();

    reply = problem(500, "INTERNAL");
    fireEvent.click(screen.getByRole("button", { name: "Поставити категорії транзакціям без категорії" }));
    await waitFor(() =>
      expect(
        screen.getByText("Не вдалося поставити категорії транзакціям без категорії. Спробуйте ще раз."),
      ).toBeTruthy(),
    );
  });

  it("BUD-14@poc FR 18 / AC23: with no rule at all the button works and its result, with «Відмінити», is shown over the empty list", async () => {
    const UNDO = `POST /v1/category-rule-bulk-runs/${RUN_ID}/undo`;
    let undo: Reply = problem(500, "INTERNAL");
    open(
      { [APPLY]: { status: 201, body: run({ count: 3, processed: 3, changed: 3 }) }, [UNDO]: () => undo },
      [],
    );
    fireEvent.click(await button());
    expect(await screen.findByText("Транзакції отримали категорію: 3 з 3")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    expect(await screen.findByText("Не вдалося відмінити запуск")).toBeTruthy();
    undo = {
      status: 200,
      body: run({ status: "undone", undo: { available: false, until: null, restored: 3, notRestored: 0 } }),
    };
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    expect(
      await screen.findByText("Запуск відмінено. Відновлено транзакцій: 3, не відновлено: 0"),
    ).toBeTruthy();
  });

  it("BUD-14@poc FR 18 / AC23: with no rule at all a failure and another run in progress are shown too", async () => {
    let reply: Reply = problem(500, "INTERNAL");
    open({ [APPLY]: () => reply }, []);
    fireEvent.click(await button());
    expect(
      await screen.findByText("Не вдалося поставити категорії транзакціям без категорії. Спробуйте ще раз."),
    ).toBeTruthy();
    reply = problem(409, "RULE_RUN_RUNNING");
    fireEvent.click(await button());
    expect(await screen.findByText("Інший запуск ще триває. Зачекайте його завершення.")).toBeTruthy();
  });
});
