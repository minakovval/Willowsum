import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthApiProvider } from "../../auth/api.ts";
import { fakeApi, resetAuthState, type Reply } from "../../auth/testing.tsx";
import { ReimportReview } from "./ReimportReview.tsx";
import { picksOf, sendSheetDecisions } from "./sheetDecisions.ts";

/**
 * IMP-04@main-flows FR 3, FR 4; IMP-18@main-flows FR 1 (scenario 5 «Оновлена таблиця через місяць», #1761 part 2): on
 * «Перевірка» a table imported before is compared with its last import (`GET …/files/{id}/comparison`, read only); the
 * person's «Взяти» and «Прибрати» are kept for «Застосувати», which sends them before the apply. Synthetic data only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACC = "00000000-0000-4000-8000-0000000000c1";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const FP = (n: number) => `s1:0123456789:2026031${n}:0123456789:0123456789:0123456789:0`;
const sheet = (date: string, amount: string, description: string) => ({
  date,
  amount: { amount, currency: "EUR" },
  description,
  category: null,
});
const COMPARED = {
  reimport: true,
  rows: [
    {
      row: 2,
      accountId: ACC,
      kind: "unchanged",
      of: id(20),
      fingerprint: FP(2),
      sheet: sheet("2026-03-13", "-45", "Кава"),
    },
    {
      row: 3,
      accountId: ACC,
      kind: "changed",
      of: id(21),
      field: "amount",
      take: "sheet",
      yourChange: false,
      fingerprint: FP(3),
      sheet: sheet("2026-03-16", "-82", "Аптека"),
    },
    { row: 4, accountId: ACC, kind: "new", fingerprint: FP(4), sheet: sheet("2026-03-20", "-30", "Хліб") },
  ],
  missing: [{ transactionId: id(22), accountId: ACC, decision: "keep" }],
  counts: { all: 4, changed: 1, new: 1, missing: 1, unchanged: 1 },
};
const NONE = {
  reimport: false,
  rows: [],
  missing: [],
  counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
};
const books = (n: number, description: string, amount: string): Reply => ({
  status: 200,
  body: {
    id: id(n),
    date: "2026-03-16",
    description,
    counterparty: null,
    amount: { amount, currency: "EUR" },
  },
});

function space(comparison: unknown = COMPARED, over: Record<string, Reply> = {}) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}/files/${F1}/comparison`]: { status: 200, body: comparison },
    "POST /v1/import/bank-merge-plan": { status: 200, body: { auto: [], doubtful: [], unpaired: ["row:4"] } },
    "POST /v1/import/sheet-decisions": { status: 200, body: { applied: 2 } },
    [`GET /v1/transactions/${id(21)}`]: books(21, "Аптека", "-80"),
    [`GET /v1/transactions/${id(22)}`]: books(22, "Ринок", "-120.5"),
    ...over,
  });
}
const show = (api: ReturnType<typeof fakeApi>, batchId = BATCH) =>
  render(
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={api.client}>
        <ReimportReview batchId={batchId} fileId={F1} />
      </AuthApiProvider>
    </I18nProvider>,
  );

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("IMP-04@main-flows FR 3: «Перевірка» of a re-imported table", () => {
  it("IMP-04@main-flows FR 3: the updated table shows «Без змін», «Змінені», «Нові» and «Зниклі з таблиці» with the server's counts, and no apply of its own", async () => {
    const api = space();
    show(api);
    const tabs = await screen.findByRole("tablist", { name: "Які рядки показати" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((x) => x.getAttribute("aria-label")),
    ).toEqual(["Усі, 4", "Змінені, 1", "Нові, 1", "Зниклі з таблиці, 1", "Без змін, 1"]);
    // «Застосувати» is the step's own; the comparison sends nothing.
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
    expect(api.calls.some((c) => c.path === "/v1/import/sheet-decisions")).toBe(false);
  });

  it("IMP-18@main-flows FR 1: a table never imported before shows no comparison", async () => {
    const api = space(NONE);
    const { container } = show(api);
    await new Promise((r) => setTimeout(r, 20));
    expect(api.calls.map((c) => c.path)).toEqual([`/v1/import/batches/${BATCH}/files/${F1}/comparison`]);
    expect(container.textContent).toBe("");
  });

  it("IMP-04@main-flows FR 4: «Прибрати» of a vanished row is kept for the batch's «Застосувати»", async () => {
    const batch = id(90);
    const api = fakeApi({
      [`GET /v1/import/batches/${batch}/files/${F1}/comparison`]: { status: 200, body: COMPARED },
      "POST /v1/import/bank-merge-plan": {
        status: 200,
        body: { auto: [], doubtful: [], unpaired: ["row:4"] },
      },
      [`GET /v1/transactions/${id(21)}`]: books(21, "Аптека", "-80"),
      [`GET /v1/transactions/${id(22)}`]: books(22, "Ринок", "-120.5"),
    });
    show(api, batch);
    const tabs = await screen.findByRole("tablist", { name: "Які рядки показати" });
    fireEvent.click(within(tabs).getByRole("tab", { name: "Зниклі з таблиці, 1" }));
    const select = screen.getByRole("combobox", { name: "Взяти" });
    fireEvent.change(select, { target: { value: "remove" } });
    expect(picksOf(batch, F1).get(`missing:${id(22)}`)).toBe("remove");
  });
});

describe("IMP-04@main-flows FR 4: the decisions sent before the apply", () => {
  it("IMP-04@main-flows FR 4: by default the changed row takes the table's amount and the vanished row stays — one request", async () => {
    const api = space();
    const out = await sendSheetDecisions(api.client, BATCH, [F1]);
    expect(out).toEqual({ ok: true, data: { applied: 2 } });
    const sent = api.calls.filter((c) => c.path === "/v1/import/sheet-decisions");
    expect(sent.map((c) => c.body)).toEqual([
      {
        decisions: [
          {
            kind: "take",
            transactionId: id(21),
            fingerprint: FP(3),
            take: "sheet",
            amount: { amount: "-82", currency: "EUR" },
          },
        ],
      },
    ]);
  });

  it("IMP-18@main-flows FR 1: a table never imported before sends nothing", async () => {
    const api = space(NONE);
    expect(await sendSheetDecisions(api.client, BATCH, [F1])).toEqual({ ok: true, data: { applied: 0 } });
    expect(api.calls.some((c) => c.path === "/v1/import/sheet-decisions")).toBe(false);
  });

  it("IMP-04@main-flows FR 4: a comparison that cannot be read stops before any decision", async () => {
    const api = space(COMPARED, {
      [`GET /v1/import/batches/${BATCH}/files/${F1}/comparison`]: {
        status: 409,
        body: { code: "BATCH_STATE_CONFLICT" },
      },
    });
    expect((await sendSheetDecisions(api.client, BATCH, [F1])).ok).toBe(false);
    expect(api.calls.some((c) => c.path === "/v1/import/sheet-decisions")).toBe(false);
  });
});
