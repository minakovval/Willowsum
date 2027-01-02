import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import {
  fakeApi,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { armApply, takeApplyIntent } from "./applyIntent.ts";
import { BRAND_NAME } from "@willowsum/i18n";

/**
 * IMP-08@poc c) (wave 2, row 138) — the step «Результат» of the import wizard, S-174 (canvas PocMoneyImport3 and the «Тексти»
 * board PocMoneyImport3Texts), on the import-sessions routes: `GET …/import/batches/{id}`, `POST …/apply` (IMP-01, IMP-05
 * FR 11, IMP-04 FR 7), `GET …/result` (#673), `POST …/rollback` (IMP-04 FR 8, #666). Synthetic batches and rows only.
 */

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const NAME1 = "privat-oct-2026.xls";
const NAME2 = "mono-oct-2026.csv";

const FUTURE = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();

const batchOf = (state: string, over: Record<string, unknown> = {}) => ({
  id: BATCH,
  name: null,
  state,
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: state === "applied" ? FUTURE : null,
  files: { accepted: 2, rejected: 0 },
  ...over,
});
const detail = (state: string) => ({
  ...batchOf(state),
  fileList: [F1, F2].map((id, i) => ({
    id,
    position: i + 1,
    fileName: i === 0 ? NAME1 : NAME2,
    status: "accepted",
    format: "csv",
    sizeBytes: 214_000,
    rejectionCode: null,
    createdAt: "2026-11-02T10:00:00Z",
    rejection: null,
  })),
});
const COUNTS = {
  import: 170,
  repeat: 2,
  merge: 3,
  "possible-duplicate": 1,
  replace: 3,
  duplicate: 4,
  "already-imported": 3,
};
const resultOf = (state = "applied", over: Record<string, unknown> = {}) => ({
  batch: batchOf(state),
  result: { counts: COUNTS },
  appliedAt: "2026-11-02T11:00:00Z",
  followUp:
    state === "rolled-back"
      ? null
      : { cardPaymentTransfers: 0, transferProposals: { count: 4, more: false }, uncategorized: 9 },
  ...over,
});
const applied = (first = true) => ({
  batch: batchOf("applied"),
  result: { counts: COUNTS },
  appliedAt: "2026-11-02T11:00:00Z",
  first,
});

type Handlers = Record<string, (c: Call, u: URL) => Reply | Promise<Reply>>;
/** A batch that is parsed and reviewed (not applied yet); `over` replaces any route. */
const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};
/** IMP-04@main-flows FR 3: no file of the batch is a table imported before — no comparison, no decisions. */
const NO_REIMPORT = {
  status: 200,
  body: {
    reimport: false,
    rows: [],
    missing: [],
    counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
  },
};
function api(over: Handlers = {}, state = "needs-review") {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: detail(state) }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/comparison`]: () => NO_REIMPORT,
    [`GET /v1/import/batches/${BATCH}/files/${F2}/comparison`]: () => NO_REIMPORT,
    [`POST /v1/import/batches/${BATCH}/apply`]: () => ({ status: 200, body: applied() }),
    [`GET /v1/import/batches/${BATCH}/result`]: () => ({ status: 200, body: resultOf() }),
    [`GET /v1/import/batches/${BATCH}/rollback`]: () => ({
      status: 200,
      body: {
        batch: batchOf("applied"),
        rollback: {
          transactions: 9,
          changed: 1,
          transfers: 0,
          pairs: 0,
          removal: { keepChanged: SIDE, all: SIDE },
        },
      },
    }),
    // IMP-08@main-flows FR 14 (G17): the step «Готово» also reads what the import made and what is doubtful.
    [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({ status: 200, body: { accounts: [] } }),
    [`GET /v1/import/batches/${BATCH}/created-categories`]: () => ({ status: 200, body: { categories: [] } }),
    "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
    ...over,
  });
}
const at = `#${importPath(BATCH, "result")}`;
const posts = (calls: Call[], suffix: string) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith(suffix));
const refused = (rows: { path: string; issue: string }[]): Reply => ({
  status: 422,
  body: {
    type: "urn:willowsum:problem:import_rows_refused",
    title: "IMPORT_ROWS_REFUSED",
    status: 422,
    code: "IMPORT_ROWS_REFUSED",
    supportId: SUPPORT_ID,
    errors: rows.map((r) => ({ in: "path", ...r })),
  },
  headers: { "content-type": "application/problem+json" },
});

beforeEach(() => {
  armApply(BATCH);
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-08@poc c) follow-ups of #677 (security probes, issue #678)", () => {
  it("P1 back/forward: leaving the step mid-apply and coming back joins the same request — one apply", async () => {
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    let applied2 = false;
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () => gate.then((r) => ((applied2 = true), r)),
      [`GET /v1/import/batches/${BATCH}`]: () => ({
        status: 200,
        body: detail(applied2 ? "applied" : "needs-review"),
      }),
    });
    const a = renderAt(at, client);
    await screen.findByRole("heading", { name: "Застосовуємо імпорт…" });
    a.unmount();
    renderAt(at, client, { strict: true });
    release({ status: 200, body: applied() });
    expect(
      await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` }),
    ).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(1);
  });

  it("IMP-08@main-flows FR 13: while the apply request runs a bar without a share and «Можна закрити вікно…»; the sentence is not said before the request is sent", async () => {
    let compare: (r: Reply) => void = () => undefined;
    const comparing = new Promise<Reply>((r) => (compare = r));
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    const { client, calls } = api({
      [`GET /v1/import/batches/${BATCH}/files/${F1}/comparison`]: () => comparing,
      [`POST /v1/import/batches/${BATCH}/apply`]: () => gate,
    });
    renderAt(at, client);
    const bar = await screen.findByRole("progressbar", { name: "Застосовуємо імпорт" });
    expect(bar.getAttribute("aria-valuenow")).toBeNull();
    // FR 14: the earlier steps of the row are shown passed while the batch is written.
    const steps = within(screen.getByRole("list", { name: "Кроки імпорту" }));
    for (const name of ["Крок 1: Файли", "Крок 2: Рахунки", "Крок 4: Перевірка"])
      expect(steps.getByRole("button", { name: `${name} — заповнено` })).toBeTruthy();
    expect(screen.queryByText("Рахуємо…")).toBeNull();
    // The sheet's decisions still go first: closing the window now would lose the apply.
    expect(screen.queryByText("Можна закрити вікно, застосування триватиме.")).toBeNull();
    compare({ status: 200, body: { reimport: false } });
    expect(await screen.findByText("Можна закрити вікно, застосування триватиме.")).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(1);
    release({ status: 200, body: applied() });
    await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
  });

  it("P2 back/forward after the apply: the remount reads the applied batch and sends no second apply", async () => {
    let done = false;
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () => ((done = true), { status: 200, body: applied() }),
      [`GET /v1/import/batches/${BATCH}`]: () => ({
        status: 200,
        body: detail(done ? "applied" : "needs-review"),
      }),
    });
    const a = renderAt(at, client, { strict: true });
    await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
    a.unmount();
    renderAt(at, client, { strict: true });
    await screen.findByText(/Імпорт уже застосовано/);
    expect(posts(calls, "/apply")).toHaveLength(1);
  });

  it("P3 rollback: opening the dialog and «Скасувати» send nothing; a double click on confirm sends one request", async () => {
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    const { client, calls } = api({ [`POST /v1/import/batches/${BATCH}/rollback`]: () => gate });
    renderAt(at, client);
    await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }));
    fireEvent.click(within(dialog).getByRole("button", { name: /Не скасовувати/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/rollback")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Транзакцій з цих файлів/);
    const ok = within(dialog).getByRole("button", { name: "Скасувати імпорт" });
    fireEvent.click(ok);
    fireEvent.click(ok);
    await waitFor(() => expect(posts(calls, "/rollback")).toHaveLength(1));
    release(problem(500, "INTERNAL"));
    await within(dialog).findByText(/Помилка/);
    expect(posts(calls, "/rollback")).toHaveLength(1);
  });

  it("P4 rollback: no rollbackUntil, or a batch not applied, offers no rollback", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", { batch: batchOf("applied", { rollbackUntil: null }) }),
      }),
    });
    renderAt(at, client);
    await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
    expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
  });

  it("P5 refused rows: issue codes and file names are text, never markup; an unknown file id is not looked up elsewhere", async () => {
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () =>
        refused([
          { path: `files[${F1}].rows[7]`, issue: "<img src=x onerror=alert(1)>" },
          { path: "files[zzz].rows[1]", issue: "fee" },
        ]),
    });
    const { container } = renderAt(at, client);
    await screen.findByText(/onerror=alert\(1\)/);
    expect(container.querySelector("img")).toBeNull();
    expect(screen.queryByText("Створено")).toBeNull();
  });

  it("P6 IMP-08@poc c): a batch in parsed/needs-review reached by the address alone (no click) is not applied; the button applies it once", async () => {
    takeApplyIntent(BATCH);
    const { client, calls } = api();
    renderAt(at, client, { strict: true });
    await screen.findByRole("heading", { name: "Застосувати імпорт?" });
    expect(posts(calls, "/apply")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Застосувати" }));
    expect(
      await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` }),
    ).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(1);
  });

  it("P7 IMP-08@main-flows FR 13: a batch applied but reported applying:true is only read; no apply without a click, and the result follows", async () => {
    let applying = true;
    const { client, calls } = api(
      {
        [`GET /v1/import/batches/${BATCH}`]: () => ({
          status: 200,
          body: { ...detail("applied"), applying },
        }),
      },
      "applied",
    );
    takeApplyIntent(BATCH);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Застосовуємо імпорт…" });
    expect(posts(calls, "/apply")).toHaveLength(0);
    applying = false;
    expect(
      await screen.findByRole(
        "heading",
        { name: `Застосовано · Ваші дані в ${BRAND_NAME}` },
        { timeout: 3000 },
      ),
    ).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(0);
  });

  it("P8 IMP-08@poc c): «Спробувати ще раз» after a failed apply applies again (a new click), once", async () => {
    let n = 0;
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () => (++n === 1 ? problem(500, "INTERNAL") : gate),
    });
    renderAt(at, client);
    fireEvent.click(await screen.findByRole("button", { name: /Спробувати ще раз|Повторити/ }));
    await waitFor(() => expect(posts(calls, "/apply")).toHaveLength(2));
    await screen.findByRole("heading", { name: "Застосовуємо імпорт…" });
    release({ status: 200, body: applied() });
    expect(
      await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` }),
    ).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(2);
  });

  it("P9 IMP-04@poc FR 8: the kept changed transactions are listed after the rollback, each a link to its transaction", async () => {
    const K = "00000000-0000-4000-8000-0000000000c1";
    let rolled = false;
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/rollback`]: () => ({
        status: 200,
        body: {
          batch: ((rolled = true), batchOf("rolled-back")),
          rollback: {
            mode: "keep-changed",
            counts: { rolledBack: 9, kept: 1, transfers: 0, restored: 0 },
            kept: [K],
            rolledBackAt: "2026-11-03T10:00:00Z",
          },
          first: true,
        },
      }),
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        // The stored result of the rolled-back batch carries the rollback and its counts.
        body: rolled
          ? {
              ...resultOf("rolled-back"),
              rollback: {
                mode: "keep-changed",
                counts: { rolledBack: 9, kept: 1, transfers: 0, restored: 0 },
                kept: [K],
                rolledBackAt: "2026-11-03T10:00:00Z",
                reversalsPending: 0,
              },
            }
          : resultOf("applied"),
      }),
      [`GET /v1/import/batches/${BATCH}/transactions`]: () => ({
        status: 200,
        body: {
          items: [
            {
              id: K,
              date: "2026-10-05",
              description: "Крамниця «Зразок»",
              accountId: "00000000-0000-4000-8000-0000000000a7",
              categoryId: null,
              kind: "plain",
              amount: { amount: "-10.00", currency: "UAH" },
            },
          ],
          nextCursor: null,
          count: 1,
          from: "2026-10-05",
          to: "2026-10-05",
        },
      }),
    });
    renderAt(at, client);
    await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Транзакцій з цих файлів/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    await screen.findByRole("heading", { name: "Імпорт скасовано" });
    const kept = await screen.findByRole("table", { name: "Залишені транзакції" });
    const link = within(kept).getByRole("link", { name: "Крамниця «Зразок»" });
    expect(link.getAttribute("href")).toContain(K);
  });

  it("IMP-08@poc c): Q1 an intent armed while an apply is in flight (second click on the review link) is not left armed for a later visit by address", async () => {
    takeApplyIntent(BATCH);
    armApply(BATCH);
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    let n = 0;
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () => (++n === 1 ? gate : { status: 200, body: applied() }),
    });
    const a = renderAt(at, client);
    await screen.findByRole("heading", { name: "Застосовуємо імпорт…" });
    a.unmount();
    armApply(BATCH); // back to the review step, «Застосувати» clicked again; the result step joins the run in flight
    const b = renderAt(at, client);
    release(problem(500, "INTERNAL"));
    await screen.findByRole("alert");
    b.unmount();
    // later, the same tab opens the result step by address (no click in this visit)
    renderAt(at, client);
    await screen.findByRole("heading", { name: /Застосувати імпорт\?|Імпорт завершено/ });
    expect(posts(calls, "/apply")).toHaveLength(1);
  });
  it("IMP-08@poc c): Q3 «Спробувати ще раз» after a failed read of the batch only reads: a reviewed batch then asks «Застосувати партію?», no apply", async () => {
    takeApplyIntent(BATCH);
    let n = 0;
    const { client, calls } = api({
      [`GET /v1/import/batches/${BATCH}`]: () =>
        ++n === 1 ? problem(500, "INTERNAL") : { status: 200, body: detail("needs-review") },
    });
    renderAt(at, client);
    fireEvent.click(await screen.findByRole("button", { name: /Спробувати ще раз/ }));
    await screen.findByRole("heading", { name: "Застосувати імпорт?" });
    expect(posts(calls, "/apply")).toHaveLength(0);
  });

  it("IMP-08@poc c): Q4 a double click on «Застосувати» of the step sends one apply", async () => {
    takeApplyIntent(BATCH);
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    const { client, calls } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => gate });
    renderAt(at, client, { strict: true });
    await screen.findByRole("heading", { name: "Застосувати імпорт?" });
    const b = screen.getByRole("button", { name: "Застосувати" });
    fireEvent.click(b);
    fireEvent.click(b);
    await screen.findByRole("heading", { name: "Застосовуємо імпорт…" });
    release({ status: 200, body: applied() });
    await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
    expect(posts(calls, "/apply")).toHaveLength(1);
  });
});
