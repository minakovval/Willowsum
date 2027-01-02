import { cleanup, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderAt, resetAuthState } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { BATCH, F1, message, wizardApi, type Model } from "./imp08-refusals.testing.ts";
import { resetNewPairs } from "./newPairs.ts";
import { toBeWritten, type FileData } from "./questionsModel.ts";

/**
 * IMP-08@main-flows FR 6: the status line before «Застосувати» says how many transactions will be added and to how many
 * accounts — the server's count of the rows it would write, and nothing when it is not known. Synthetic data only.
 */
const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const F2 = "00000000-0000-4000-8000-0000000000f2";

type Written = FileData["toWrite"];
const files = (...ids: string[]) => ids.map((fileId) => ({ fileId }));
const dataOf = (entries: readonly (readonly [string, Written])[]) =>
  new Map(entries.map(([id, toWrite]) => [id, { toWrite }]));

describe("IMP-08@main-flows FR 6: toBeWritten", () => {
  it("IMP-08@main-flows FR 6: adds the rows of every file and counts each account that gets a row once", () => {
    const data = dataOf([
      [
        F1,
        [
          { accountId: A, rows: 3 },
          { accountId: B, rows: 0 },
        ],
      ],
      [F2, [{ accountId: A.toUpperCase(), rows: 2 }]],
    ]);
    expect(toBeWritten(files(F1, F2), data)).toEqual({ rows: 5, accounts: 1 });
  });

  it("IMP-08@main-flows FR 6: one file without a count — no number at all", () => {
    for (const unknown of [null, undefined]) {
      const data = dataOf([
        [F1, [{ accountId: A, rows: 3 }]],
        [F2, unknown],
      ]);
      expect(toBeWritten(files(F1, F2), data)).toBeNull();
    }
    expect(toBeWritten(files(F1, F2), dataOf([[F1, [{ accountId: A, rows: 3 }]]]))).toBeNull();
  });

  it("IMP-08@main-flows FR 6: nothing to add — no count line", () => {
    expect(toBeWritten(files(F1), dataOf([[F1, [{ accountId: A, rows: 0 }]]]))).toBeNull();
    expect(toBeWritten([], new Map())).toBeNull();
  });
});

const duplicates = (toWrite: Written): NonNullable<Model["over"]> => ({
  [`GET /v1/import/batches/${BATCH}/files/${F1}/duplicates`]: () => ({
    status: 200,
    body: { items: [], nextCursor: null, toWrite },
  }),
});
const open = (step: "review" | "categories", model: Model) =>
  renderAt(`#${importPath(BATCH, step)}`, wizardApi(model).client);
const text = () => document.body.textContent!.replace(/\u00a0/g, " ");
const apply = () => screen.queryByRole("button", { name: "Застосувати" });
const SAID = "Буде записано 7 транзакцій у 2 рахунках. До застосування нічого не змінюється.";
const counted: Written = [
  { accountId: A, rows: 5 },
  { accountId: B, rows: 2 },
];

describe("IMP-08@main-flows FR 6: the status line before «Застосувати»", () => {
  beforeEach(() => {
    installMatchMedia({ width: 1280 });
    resetAuthState();
    resetNavigationSession();
    resetNewPairs();
  });
  afterEach(cleanup);

  it("IMP-08@main-flows FR 6, AC76: «Перевірка» says how many transactions go to how many accounts", async () => {
    open("review", { accountId: A, over: duplicates(counted) });
    await waitFor(() => expect(text()).toContain(SAID));
    expect(apply()?.getAttribute("aria-disabled")).not.toBe("true");
  });

  it("IMP-08@main-flows FR 6: one transaction in one account", async () => {
    open("review", { accountId: A, over: duplicates([{ accountId: A, rows: 1 }]) });
    await waitFor(() =>
      expect(text()).toContain(
        "Буде записано 1 транзакцію у 1 рахунку. До застосування нічого не змінюється.",
      ),
    );
  });

  it("IMP-08@main-flows FR 6: no count from the server — no number is shown", async () => {
    open("review", { accountId: A, over: duplicates(null) });
    await waitFor(() => expect(text()).toContain("Можна застосовувати"));
    expect(text()).not.toContain("Буде записано");
  });

  it("IMP-08@main-flows FR 6: «Застосувати» not available — no count", async () => {
    open("review", {
      accountId: A,
      refusals: [
        {
          code: "review-rows",
          message: message["review-rows"],
          files: [{ fileId: F1, count: 1, rows: [2], dateOrder: false }],
        },
      ],
      over: duplicates(counted),
    });
    await screen.findAllByText(new RegExp(message["review-rows"].uk));
    expect(text()).not.toContain("Буде записано");
  });

  it("IMP-08@main-flows FR 6, AC6: «Категорії» with «Застосувати» says the same", async () => {
    open("categories", { accountId: A, categories: true, over: duplicates(counted) });
    await waitFor(() => expect(text()).toContain(SAID));
    expect(apply()).toBeTruthy();
  });
});
