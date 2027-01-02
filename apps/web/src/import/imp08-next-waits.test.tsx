import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { REQUEST_LIMIT } from "./useReviewStep.ts";

/**
 * IMP-08@main-flows FR 8 (#2264): «Перевірка» opens only when every decision of «Рахунки» is saved — a decision can make
 * the server read the file again (the batch is «в обробці» meanwhile, and its reads answer 409 BATCH_STATE_CONFLICT).
 * Synthetic batches only.
 */
vi.setConfig({ testTimeout: 30_000 });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACC1 = "00000000-0000-4000-8000-000000000a01";
const accountsHash = `#${importPath(BATCH, "accounts")}`;
const reviewHash = `#${importPath(BATCH, "review")}`;

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 4,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  // A read file: «Перевірка» of a batch with none says so instead (IMP-08@main-flows FR 13).
  fileList: [{ id: F1, fileName: "rozbir.csv", status: "accepted" }],
};
const row = {
  parts: [{ fileId: F1, key: null }],
  name: "Кредитка",
  source: "statement",
  currency: "UAH",
  period: { from: "2024-01-01", to: "2024-12-31" },
  rowCount: 12,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
};
const card = {
  id: ACC1,
  kind: "credit-card",
  group: "credit",
  name: "Картка",
  institution: null,
  number: { last4: "1234", masked: "··1234" },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-01",
  favourite: false,
  hidden: false,
  includeInNetWorth: true,
  state: "active",
  inProfileCurrency: { total: null, approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
};

const ok: Reply = { status: 200, body: { version: 5 } };
function gate() {
  let open!: (r: Reply) => void;
  const reply = new Promise<Reply>((resolve) => (open = resolve));
  return { reply, open };
}

/** `saves`: the answer of each `POST …/decisions` in order (then 200). While one is unanswered, the check reads 409. */
function server(saves: readonly (Reply | Promise<Reply>)[]) {
  let sent = 0;
  let open = 0;
  // As the server does: the account list reports the last decision saved (IMP-08@main-flows FR 6 reads it on «Перевірка»).
  let kept: object = row;
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: [kept] } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: async (call) => {
      const answer = saves[sent++] ?? ok;
      open += 1;
      const reply = await answer;
      open -= 1;
      if (reply !== "network" && reply.status === 200) {
        const { action, accountId } = (call.body as { decisions: { action: string; accountId?: string }[] })
          .decisions[0]!;
        kept = { ...row, decision: action, accountId: accountId ?? null };
      }
      return reply;
    },
    "GET /v1/accounts": () => ({ status: 200, body: { items: [card], nextCursor: null } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: {
        batch: { id: BATCH, state: "parsed" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [{ fileId: F1, state: "parsed", accountId: ACC1, rowCount: 12 }],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/review`]: () => ({
      status: 200,
      body: {
        counts: { rows: 12, states: { ok: 12 }, changed: 0, signUnconfirmed: 0 },
        signGroup: { rows: 0, action: null },
        analysis: {
          table: { headerRow: 1, dataRows: 12, evidence: [] },
          columns: [],
          dates: null,
          numbers: null,
          sign: null,
          currency: { mode: "file", code: "UAH", evidence: [] },
        },
        encoding: null,
        delimiter: null,
      },
    }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/duplicates`]: () => ({
      status: 200,
      body: { items: [], nextCursor: null, accountId: ACC1 },
    }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/review/rows`]: () => ({
      status: 200,
      body: { items: [], nextCursor: null },
    }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () =>
      open > 0
        ? problem(409, "BATCH_STATE_CONFLICT")
        : { status: 200, body: { ready: true, refusals: [], files: [] } },
    [`GET /v1/import/batches/${BATCH}/decisions`]: () => ({
      status: 200,
      body: { version: 4, decisions: [], nextCursor: null },
    }),
  });
}

const posts = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .map((c) => (c.body as { decisions: { action: string }[] }).decisions.map((d) => d.action).join());
const next = () => screen.getByRole("button", { name: "Далі: перевірка" });
const checkTitle = () => screen.findByRole("heading", { level: 2, name: /перед застосуванням|Питань немає/ });
const decision = () => screen.getByRole("combobox", { name: /Що зробити з рахунком/ }) as HTMLSelectElement;
const chooseCard = () => {
  fireEvent.change(decision(), { target: { value: "existing" } });
  fireEvent.change(screen.getByRole("combobox", { name: /Наявний рахунок для/ }), {
    target: { value: ACC1 },
  });
};
const tick = () => new Promise((r) => setTimeout(r, 50));
async function open(saves: readonly (Reply | Promise<Reply>)[]) {
  const s = server(saves);
  renderAt(accountsHash, s.client);
  await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
  await waitFor(() => expect(next().getAttribute("aria-disabled")).not.toBe("true"));
  return s;
}

const limit = REQUEST_LIMIT.ms;
beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(() => {
  REQUEST_LIMIT.ms = limit;
  cleanup();
});

describe("IMP-08@main-flows: «Далі» of «Рахунки» waits for the decisions", () => {
  it("IMP-08@main-flows FR 8: with a slow second POST …/decisions the check opens after it, with its questions and no error", async () => {
    const second = gate();
    const { calls } = await open([ok, second.reply]);
    chooseCard();
    fireEvent.click(next());
    await tick();
    expect(window.location.hash).toBe(accountsHash);
    second.open(ok);
    await checkTitle();
    expect(window.location.hash).toBe(reviewHash);
    expect(screen.queryByText("Не вдалося завантажити питання перевірки")).toBeNull();
    expect(posts(calls)).toEqual(["create", "existing"]);
  });

  it("IMP-08@main-flows FR 8: the person's choice is sent after the default is saved, so the default cannot overwrite it", async () => {
    const first = gate();
    const { calls } = await open([first.reply]);
    chooseCard();
    await tick();
    expect(posts(calls)).toEqual(["create"]);
    first.open(ok);
    await waitFor(() => expect(posts(calls)).toEqual(["create", "existing"]));
  });

  it("IMP-08@main-flows FR 8: two presses of «Далі» while a decision is saved open the check once", async () => {
    const second = gate();
    const { calls } = await open([ok, second.reply]);
    chooseCard();
    let moves = 0;
    const count = () => (moves += 1);
    window.addEventListener("hashchange", count);
    fireEvent.click(next());
    fireEvent.click(next());
    second.open(ok);
    await checkTitle();
    await tick();
    window.removeEventListener("hashchange", count);
    expect(moves).toBe(1);
    expect(posts(calls)).toEqual(["create", "existing"]);
  });

  it("IMP-08@main-flows FR 8: the second save fails — the step stays with the choice and the note, and «Далі» sends it again", async () => {
    const second = gate();
    const { calls } = await open([ok, second.reply]);
    chooseCard();
    fireEvent.click(next());
    second.open(problem(500, "INTERNAL"));
    await screen.findByText(/Не вдалося зберегти рішення/);
    await tick();
    expect(window.location.hash).toBe(accountsHash);
    expect(decision().value).toBe("existing");
    expect((screen.getByRole("combobox", { name: /Наявний рахунок для/ }) as HTMLSelectElement).value).toBe(
      ACC1,
    );
    expect(posts(calls)).toEqual(["create", "existing"]);
    fireEvent.click(next());
    await checkTitle();
    expect(posts(calls)).toEqual(["create", "existing", "existing"]);
    const last = calls.filter((c) => c.method === "POST").at(-1)!.body;
    expect(within(document.body).queryByText(/Не вдалося зберегти рішення/)).toBeNull();
    expect(last).toMatchObject({ decisions: [{ action: "existing", accountId: ACC1 }] });
  });

  it("IMP-08@main-flows FR 8: a save that is never answered ends as not saved — the step does not wait for ever", async () => {
    REQUEST_LIMIT.ms = 300;
    await open([ok, gate().reply]);
    chooseCard();
    fireEvent.click(next());
    await screen.findByText(/Не вдалося зберегти рішення/);
    expect(window.location.hash).toBe(accountsHash);
  });
});
