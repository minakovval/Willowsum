import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState, type Call } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import type { AccountRow } from "./accountsApi.ts";
import { codeName, defaultChoice, namedFromFile, proposalLine, savedChoice } from "./accountsModel.ts";
import type { AccountItem } from "./api.ts";

/**
 * IMP-08@main-flows FR 7, AC57–AC60: «Рахунки» shows the server's offer of an existing account and says why. Synthetic
 * accounts and files only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const MINE = "00000000-0000-4000-8000-000000000a01";
const at = `#${importPath(BATCH, "accounts")}`;

const mine = {
  id: MINE,
  kind: "current",
  name: "Повсякденний",
  status: "active",
  number: null,
  currencies: [{ currency: "UAH" }],
} as unknown as AccountItem;

const offer = (sure: boolean, reasons: unknown[], accountId = MINE) => ({ accountId, sure, reasons });
const OPS = { kind: "operations", matched: 7, checked: 8 };
const BALANCE = { kind: "balance", date: "2025-11-20" };

const row = (over: Record<string, unknown> = {}) =>
  ({
    parts: [{ fileId: F1, key: null }],
    name: "Приклад Банк",
    source: "statement",
    currency: "UAH",
    currencies: ["UAH"],
    period: { from: "2025-01-01", to: "2025-11-20" },
    rowCount: 40,
    decision: null,
    accountId: null,
    into: null,
    awaitsConfirmation: false,
    balances: [],
    suggestedBalance: null,
    reissuedOf: [],
    proposed: null,
    ...over,
  }) as unknown as AccountRow;

describe("IMP-08@main-flows FR 7: the offered account, pure rules", () => {
  it("IMP-08@main-flows AC57: a sure offer is the default, before the account of an earlier import", () => {
    const other = { ...mine, id: "other" } as AccountItem;
    const r = row({ proposed: offer(true, [OPS]), previousAccountId: "other" });
    expect(defaultChoice(r, [other, mine])).toEqual({ action: "existing", accountId: MINE });
    expect(proposalLine(r, defaultChoice(r, [mine]), [mine])?.state).toBe("sure");
    // The person chose something else: nothing is pushed.
    expect(proposalLine(r, { action: "create" }, [mine])).toBeNull();
  });

  it("IMP-08@main-flows AC58: an unsure offer is never chosen for the person; it is suggested, and checked once chosen", () => {
    const r = row({ proposed: offer(false, [BALANCE]) });
    expect(defaultChoice(r, [mine])).toEqual({ action: "create" });
    expect(proposalLine(r, { action: "create" }, [mine])?.state).toBe("suggest");
    expect(proposalLine(r, { action: "existing", accountId: MINE }, [mine])?.state).toBe("check");
  });

  it("IMP-08@main-flows AC59, AC60: no offer, or one whose account is not among the open ones, is not shown and not chosen", () => {
    for (const r of [row(), row({ proposed: offer(true, [OPS], "gone") })]) {
      expect(defaultChoice(r, [mine])).toEqual({ action: "create" });
      expect(proposalLine(r, { action: "create" }, [mine])).toBeNull();
    }
  });

  it("IMP-08@main-flows AC59: no offer because two accounts are equally likely — the earlier import's one is not chosen", () => {
    expect(defaultChoice(row({ previousAccountId: mine.id }), [mine])).toEqual({ action: "create" });
  });

  it("IMP-08@main-flows FR 7: the person's saved decision wins over a sure offer", () => {
    const r = row({ proposed: offer(true, [OPS]), decision: "create" });
    expect(savedChoice(r, new Map())).toEqual({ action: "create" });
  });

  it("IMP-08@main-flows FR 7: a file's name that is only a code is not the account's name", () => {
    for (const code of [
      "qx7_2025-11",
      "20251120",
      "UA12 AB",
      "3f2a9c1e-7b4d-4a2e-9f10-abcdefabcdef",
      "ب7ك2 2025",
    ])
      expect(codeName(code), code).toBe(true);
    for (const name of ["Витрати 2025", "rozbir-2024", "my statement", "كشف حساب"])
      expect(codeName(name), name).toBe(false);
    const names = new Map([[F1, "qx7_2025-11.csv"]]);
    const neutral = (c: string | null) => (c ? `Рахунок ${c}` : "Рахунок із файлу");
    const named = (over: Record<string, unknown>, banks = new Map<string, string>()) =>
      namedFromFile([row({ name: null, ...over })], names, banks, undefined, neutral)[0]!.name;
    expect(named({})).toBe("Рахунок UAH");
    expect(named({ currency: null })).toBe("Рахунок із файлу");
    expect(named({}, new Map([[F1, "Приклад Банк"]]))).toBe("Приклад Банк");
  });
});

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 2, rejected: 0 },
  fileList: [
    { id: F1, fileName: "qx7_2025-11.csv", status: "accepted" },
    { id: F2, fileName: "qx8_2025-12.csv", status: "accepted" },
  ],
};

function open(rows: AccountRow[]) {
  const fake = fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: [mine], nextCursor: null } }),
    "GET /v1/me/permissions": () => ({ status: 200, body: { permissions: ["accounts.create"] } }),
  });
  renderAt(at, fake.client);
  return fake;
}
const decisions = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
const decision = () => screen.getByRole("combobox", { name: /^Що зробити з рахунком/ }) as HTMLSelectElement;
const table = () => within(screen.getByRole("table"));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

const joinedRow = (proposed: unknown) =>
  row({
    parts: [
      { fileId: F1, key: null },
      { fileId: F2, key: null },
    ],
    joined: { status: "proven", reasons: [], gaps: [] },
    proposed,
  });

describe("IMP-08@main-flows FR 7: the offered account on «Рахунки»", () => {
  it("IMP-08@main-flows AC57: a sure offer is chosen and says why, with the plural of the operations", async () => {
    open([row({ proposed: offer(true, [{ kind: "number" }, OPS]) })]);
    await screen.findByText(
      "Це ваш рахунок «Повсякденний»: збігається номер картки чи рахунку; 7 з 8 перевірених операцій уже є в ньому.",
    );
    expect(decision().value).toBe("existing");
    expect(screen.queryByRole("button", { name: /^Обрати цей рахунок/ })).toBeNull();
  });

  it("IMP-08@main-flows AC58, FR 21: an unsure offer of a joined row — «!», the reason and one button that decides every file, the focus stays", async () => {
    const { calls } = open([joinedRow(offer(false, [BALANCE]))]);
    const text = await screen.findByText(
      /^Можливо, це ваш рахунок «Повсякденний»: його залишок на .* Перевірте\.$/,
    );
    expect(text.parentElement!.textContent!.startsWith("!")).toBe(true);
    expect(decision().value).toBe("create");
    const choose = table().getByRole("button", { name: "Обрати цей рахунок для Приклад Банк" });
    choose.focus();
    fireEvent.click(choose);
    const check = await screen.findByText(/^Його залишок на .*\. Перевірте, чи це той рахунок\.$/);
    expect(decision().value).toBe("existing");
    await waitFor(() => expect(document.activeElement).toBe(check.parentElement));
    await waitFor(() =>
      expect(decisions(calls).filter((d) => d.action === "existing")).toMatchObject([
        { fileId: F1, accountId: MINE },
        { fileId: F2, accountId: MINE },
      ]),
    );
  });

  it("IMP-08@main-flows AC58: each ground of an unsure offer is said in plain words", async () => {
    open([row({ proposed: offer(false, [{ kind: "earlier-import" }, { kind: "only-bank" }]) })]);
    await screen.findByText(
      "Можливо, це ваш рахунок «Повсякденний»: цю таблицю ви вже імпортували в нього; це ваш єдиний рахунок цього банку. Перевірте.",
    );
  });

  it("IMP-08@main-flows AC60: an offer of an account that is not open says nothing", async () => {
    open([row({ proposed: offer(true, [OPS], "gone") })]);
    await screen.findByText("Буде створено рахунків: 1 · без залишку: 1");
    expect(screen.queryByText(/ваш рахунок/)).toBeNull();
  });

  it("IMP-08@main-flows FR 7: a code file name is not the account's name and is shown in the row's source line", async () => {
    const { calls } = open([row({ name: null })]);
    await screen.findByText("Рахунок UAH");
    expect(screen.getByText(/· qx7_2025-11\.csv/)).toBeTruthy();
    await waitFor(() => expect(decisions(calls)).toMatchObject([{ action: "create", name: "Рахунок UAH" }]));
  });
});
