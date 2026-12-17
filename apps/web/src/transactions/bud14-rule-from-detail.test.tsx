import { render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, resetAuthState } from "../auth/testing.tsx";
import { Card } from "./TransactionDetailPage.tsx";
import type { DetailData } from "./detail.ts";

/**
 * BUD-11@main-flows AC 1: the category source «з файлу» on the detail of a transaction from a file.
 * BUD-14@poc FR 13 (owner decision, PR #1549): on S-047 «Деталь транзакції» the pencil «Змінити правило» is replaced
 * by the link «Відкрити правило». Only the card of the detail is rendered, with the fake API. Synthetic data only.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const TX = "00000000-0000-4000-8000-0000000000aa";

function detail(categorySource: "rule" | "none" | "file"): DetailData {
  return {
    transaction: {
      id: TX,
      accountId: ACC,
      amount: { amount: "-240.00", currency: "EUR" },
      type: "expense",
      date: "2026-03-01",
      counterparty: "Сільпо",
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
      recordedAt: "2026-03-01T09:14:00Z",
    },
    category: { name: "Продукти", tone: 1 },
    categorySource,
    account: "Поточний ··4417",
    possibleDuplicate: false,
    names: new Map(),
    splitCategories: [],
  } as unknown as DetailData;
}

function show(categorySource: "rule" | "none" | "file") {
  const fake = fakeApi({
    [`GET /v1/transactions/${TX}/merchant`]: {
      status: 200,
      body: {
        transactionId: TX,
        channel: null,
        joinedFrom: null,
        originalDescription: "Сільпо",
        merchant: {
          id: "00000000-0000-4000-8000-0000000000b1",
          initials: "С",
          intermediary: false,
          mergedInto: null,
          name: "Сільпо",
        },
      },
    },
  });
  render(
    <I18nProvider initialLocale="uk">
      <HideAmountsProvider>
        <AuthApiProvider value={fake.client}>
          <Card data={detail(categorySource)} reload={() => undefined} replace={() => undefined} />
        </AuthApiProvider>
      </HideAmountsProvider>
    </I18nProvider>,
  );
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("BUD-11@main-flows AC 1: S-047 shows the source of the category", () => {
  it("BUD-11@main-flows AC 1, FIN-03@main-flows AC 5: a transaction from a file with the category «Продукти» shows the source «з файлу» beside it", () => {
    show("file");
    expect(screen.getByText("Продукти")).toBeTruthy();
    expect(screen.getByText("з файлу")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Відкрити правило" })).toBeNull();
  });
});

describe("BUD-14@poc FR 13: S-047 «Відкрити правило»", () => {
  it("BUD-14@poc FR 13: a category set by a rule shows the link «Відкрити правило» to the rules page", () => {
    show("rule");
    expect(screen.getByRole("link", { name: "Відкрити правило" }).getAttribute("href")).toContain("/rules");
  });

  it("BUD-14@poc FR 13: the detail of a transaction categorised by a rule has no pencil «Змінити правило»", () => {
    show("rule");
    expect(screen.queryByRole("button", { name: "Змінити правило" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("BUD-14@poc FR 13: the detail of a transaction with no rule has no pencil «Змінити правило» and no link", () => {
    show("none");
    expect(screen.queryByRole("button", { name: "Змінити правило" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Відкрити правило" })).toBeNull();
  });
});
