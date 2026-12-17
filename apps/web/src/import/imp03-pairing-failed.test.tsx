import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, renderAt, resetAuthState, SUPPORT_ID, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { ResultStep } from "./ResultStep.tsx";

/**
 * IMP-03@poc FR 16, AC12 — the step «Результат» (S-174) after the pairing of the apply failed: the result says so with
 * the apply kept (its counts), and «Шукати пари знову» sends `POST …/pairing` for the batch, then reads the result again.
 * The routes are the API's (test/imp03-pairing-failure.it.test.ts); synthetic batch only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b3";
const FUTURE = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();

const batch = {
  id: BATCH,
  name: null,
  state: "applied",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: FUTURE,
  files: { accepted: 1, rejected: 0 },
};
const result = (pairingFailed: boolean, pairs = 0) => ({
  batch,
  result: { counts: { import: 12 } },
  appliedAt: "2026-11-02T11:00:00Z",
  followUp: {
    cardPaymentTransfers: 0,
    transferProposals: { count: pairs, more: false },
    uncategorized: 3,
    pairingFailed,
  },
});

type Handlers = Record<string, (c: Call, u: URL) => Reply | Promise<Reply>>;
/** An applied batch (opened again by its address) whose pairing failed; `over` replaces any route. */
function api(over: Handlers = {}) {
  let failed = true;
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: { ...batch, fileList: [] } }),
    [`GET /v1/import/batches/${BATCH}/result`]: () => ({
      status: 200,
      body: result(failed, failed ? 0 : 2),
    }),
    [`GET /v1/import/batches/${BATCH}/rollback`]: () => ({ status: 200, body: { batch, rollback: null } }),
    // IMP-08@main-flows FR 14 (G17): the step «Готово» also reads what the import made and what is doubtful.
    [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({ status: 200, body: { accounts: [] } }),
    [`GET /v1/import/batches/${BATCH}/created-categories`]: () => ({ status: 200, body: { categories: [] } }),
    "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
    [`POST /v1/import/batches/${BATCH}/pairing`]: () => {
      failed = false;
      return { status: 200, body: { pairingFailed: false } };
    },
    ...over,
  });
}
const at = `#${importPath(BATCH, "result")}`;
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST");

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-03@poc AC12: the result after a failed pairing", () => {
  it("IMP-03@poc AC12: the result opened after the pairing failed shows the apply kept (its counts) and says the pair search failed, with «Шукати пари знову»; nothing is sent until it is pressed", async () => {
    const { client, calls } = api();
    renderAt(at, client);
    const banner = (await screen.findByText(/Пошук пар переказів після імпорту не вдався/)).closest(
      "section",
    )!;
    expect(banner.textContent).toContain("Транзакції імпортовано й збережено.");
    expect(within(banner).getByRole("button", { name: "Шукати пари знову" })).toBeTruthy();
    // The apply is kept: its tile is shown as for any applied batch.
    expect(screen.getByRole("region", { name: /^Транзакцій записано: 1[0-9]/ })).toBeTruthy();
    expect(posts(calls)).toEqual([]);
  });

  it("IMP-03@poc AC12: «Шукати пари знову» sends POST …/pairing once, reads the result again — the notice is gone and the pairs found are shown", async () => {
    const { client, calls } = api();
    renderAt(at, client);
    fireEvent.click(await screen.findByRole("button", { name: "Шукати пари знову" }));
    expect(await screen.findByText("2 пари")).toBeTruthy();
    expect(screen.queryByText(/Пошук пар переказів після імпорту не вдався/)).toBeNull();
    expect(posts(calls).map((c) => c.path)).toEqual([`/v1/import/batches/${BATCH}/pairing`]);
    // The result was read twice: on opening and after the search.
    expect(calls.filter((c) => c.method === "GET" && c.path.endsWith("/result"))).toHaveLength(2);
  });

  it("IMP-03@poc AC12: a search that fails again keeps the notice and says so; a refused request shows the code for support; a lost connection says so", async () => {
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/pairing`]: () => ({ status: 200, body: { pairingFailed: true } }),
    });
    const { unmount } = renderAt(at, client);
    fireEvent.click(await screen.findByRole("button", { name: "Шукати пари знову" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Пошук пар знову не вдався. Транзакції збережено, спробуйте пізніше.",
    );
    expect(screen.getByText(/Пошук пар переказів після імпорту не вдався/)).toBeTruthy();
    unmount();

    const refused = api({
      [`POST /v1/import/batches/${BATCH}/pairing`]: () => ({
        status: 500,
        body: {
          type: "urn:willowsum:problem:internal",
          title: "x",
          status: 500,
          code: "INTERNAL",
          supportId: SUPPORT_ID,
        },
        headers: { "content-type": "application/problem+json" },
      }),
    });
    const second = renderAt(at, refused.client);
    fireEvent.click(await screen.findByRole("button", { name: "Шукати пари знову" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Помилка. Не вдалося запустити пошук пар.");
    expect(alert.textContent).toContain(SUPPORT_ID);
    second.unmount();

    const lost = api({ [`POST /v1/import/batches/${BATCH}/pairing`]: () => "network" });
    renderAt(at, lost.client);
    fireEvent.click(await screen.findByRole("button", { name: "Шукати пари знову" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Перевірте з'єднання.");
  });

  it("IMP-03@poc FR 16: a pairing that did not fail shows no notice and no «Шукати пари знову»", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({ status: 200, body: result(false, 1) }),
    });
    renderAt(at, client);
    expect(await screen.findByText("1 пара")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Шукати пари знову" })).toBeNull();
  });

  it("IMP-03@poc AC12: the notice and its action read in English too", async () => {
    const { client } = api();
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <HideAmountsProvider initialHidden={false}>
            <ResultStep batchId={BATCH} />
          </HideAmountsProvider>
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(
      await screen.findByText(
        "The search for transfer pairs after the import failed. The transactions are imported and saved.",
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search for pairs again" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Search for pairs again" })).toBeNull());
  });
});
