import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BRAND_NAME, I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { vi } from "vitest";
import { en } from "../../../../packages/i18n/src/messages/en.ts";
import { uk } from "../../../../packages/i18n/src/messages/uk.ts";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { ResultStep } from "./ResultStep.tsx";
import { RollbackDialog } from "./RollbackDialog.tsx";
import { armApply, takeApplyIntent } from "./applyIntent.ts";
import { peekNewPairs, resetNewPairs } from "./newPairs.ts";
import { holdPicks } from "./reimport/sheetDecisions.ts";

/**
 * IMP-08@poc c) (wave 2, row 138) — the step «Результат» of the import wizard, S-174 (canvas PocMoneyImport3 and the «Тексти»
 * board PocMoneyImport3Texts), on the import-sessions routes: `GET …/import/batches/{id}`, `POST …/apply` (IMP-01, IMP-05
 * FR 11, IMP-04 FR 7), `GET …/result` (#673), `POST …/rollback` (IMP-04 FR 8, #666). Synthetic batches and rows only.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "import.css"), "utf8");
const sources = ["ResultStep.tsx", "resultModel.ts", "resultApi.ts", "useResultStep.ts"].map((f) =>
  readFileSync(join(dir, f), "utf8"),
);

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const NAME1 = "privat-oct-2026.xls";
const NAME2 = "mono-oct-2026.csv";

const FUTURE = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
const PAST = new Date(Date.now() - 24 * 3600 * 1000).toISOString();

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
/** A batch that is parsed and reviewed (not applied yet); `over` replaces any route. */
function api(over: Handlers = {}, state = "needs-review") {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: detail(state) }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/comparison`]: () => NO_REIMPORT,
    [`GET /v1/import/batches/${BATCH}/files/${F2}/comparison`]: () => NO_REIMPORT,
    [`POST /v1/import/batches/${BATCH}/apply`]: () => ({ status: 200, body: applied() }),
    [`GET /v1/import/batches/${BATCH}/result`]: () => ({ status: 200, body: resultOf() }),
    [`GET /v1/import/batches/${BATCH}/rollback`]: () => countsReply(),
    // IMP-08@main-flows FR 14 (G17): what the step «Готово» reads besides the result — nothing made, nothing doubtful.
    [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({ status: 200, body: { accounts: [] } }),
    [`GET /v1/import/batches/${BATCH}/created-categories`]: () => ({ status: 200, body: { categories: [] } }),
    "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
    [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ({
      status: 200,
      body: { rowCount: 0, files: [], accounts: [] },
    }),
    ...over,
  });
}
/** The dialog's counts (IMP-16 FR 4): 78 rolled back with the box on, 2 changed by hand, 1 side of a transfer. */
const countsReply = (
  rollback: Record<string, number> | null = { transactions: 78, changed: 2, transfers: 1, skippedLater: 0 },
): Reply => ({
  status: 200,
  body: { batch: batchOf("applied"), rollback: rollback && { pairs: 0, removal: REMOVAL, ...rollback } },
});
/** What the cancel dialog lists as vanishing and staying (IMP-16@main-flows FR 6, G4): nothing made by the import. */
const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};
const REMOVAL = { keepChanged: SIDE, all: SIDE };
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

/**
 * The heading is on screen while the batch or the result still loads (skeleton, «Завантажуємо результат…») and
 * while the apply runs: wait until the step is no longer busy, so the tiles, links and buttons are there.
 */
const resultShown = async () => {
  const heading = await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
  return heading;
};

/** The tile of the row «Що зробив цей імпорт» (IMP-08@main-flows FR 14): a region named `label: value`. */
const tileNamed = (label: string) => screen.getByRole("region", { name: new RegExp(`^${label}: `) });
/** The muted counts the tiles do not carry: replaced, skipped, failed, reverted. */
const extra = (label: string) =>
  within(screen.getByRole("list", { name: "Підсумок імпорту" }))
    .getByText(label)
    .parentElement!.querySelector("b")!.textContent;

beforeEach(() => {
  armApply(BATCH);
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetNewPairs();
});

describe("IMP-08@poc FR 11, AC7 — the outcome of the apply", () => {
  it("CMP-14@main-flows «Поведінка»: after the apply the earlier steps are shown passed and are not pressed", async () => {
    renderAt(at, api().client);
    await resultShown();
    const steps = within(screen.getByRole("list", { name: /Кроки/ }));
    const pressable = () =>
      steps.queryAllByRole("button").filter((b) => b.getAttribute("aria-disabled") !== "true");
    await waitFor(() => expect(pressable()).toHaveLength(0));
    expect(steps.getAllByRole("listitem")).toHaveLength(5);
    // The row's own reads fail here, as a readiness asked during the apply does (409): the marks do not depend on them.
    for (const name of ["Крок 1: Файли", "Крок 2: Рахунки", "Крок 4: Перевірка"])
      expect(steps.getByRole("button", { name: `${name} — заповнено` })).toBeTruthy();
  });

  it("IMP-08@poc AC7: arriving applies the reviewed batch once, then shows created, replaced and skipped rows, the pairs and the rows without a category (FLW-10@poc FR 4, FR 5; FLW-17@poc FR 6, AC4)", async () => {
    const { client, calls } = api();
    renderAt(at, client, { strict: true });
    expect(await resultShown()).toBeTruthy();
    // The apply is sent once, even where the page mounts twice, and the result is read after it.
    expect(posts(calls, "/apply")).toHaveLength(1);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain(`GET /v1/import/batches/${BATCH}/result`);
    // IMP-08@main-flows FR 14: 176 created + 3 replaced are 179 transactions written; the rest is a muted line.
    expect(tileNamed("Транзакцій записано").getAttribute("aria-label")).toBe("Транзакцій записано: 179");
    expect(plain(screen.getByText(/«в обробці»/).textContent)).toBe(
      "3 транзакції «в обробці» з попередніх імпортів замінено на проведені.",
    );
    expect(screen.queryByText("Замінено")).toBeNull();
    expect(extra("Пропущено дублів")).toBe("7");
    expect(plain(screen.getByText(/2 файли/).textContent)).toContain("2 файли");
    // The list «Лишилось вирішити» (the shared «Список рішень»): the pairs of the follow-up, the rows without a category.
    const list = screen.getByRole("region", { name: /^Лишилось вирішити/ });
    expect(within(list).getByText("Перекази на підтвердження")).toBeTruthy();
    expect(within(list).getByText("4 пари")).toBeTruthy();
    expect(within(list).getByText("Без категорії")).toBeTruthy();
    expect(within(list).getByText("9 транзакцій")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Пар на підтвердження: 4/ }).getAttribute("href")).toBe(
      "#/money/transactions/pairs",
    );
    // The batch has no card payments recorded as transfers yet (a later part of IMP-03): the line is not shown.
    expect(screen.queryByText(/на картку/)).toBeNull();
  });

  it("IMP-08@poc FR 12, AC7: the step confirms no pair and no category — the counts and links only", async () => {
    const { client, calls } = api();
    renderAt(at, client);
    await resultShown();
    const names = screen
      .getAllByRole("button")
      .filter(
        (b) => !b.closest("ol, .ws-decision-list, .ws-kpi-row, .imp-result-errors") && b.textContent !== "",
      )
      .map((b) => plain(b.textContent));
    expect(names).toEqual(["Скасувати імпорт", "Далі: перекази на підтвердження · 4"]);
    expect(screen.queryByRole("button", { name: /^(Підтвердити|Відхилити|Об'єднати)$/ })).toBeNull();
    // The list's actions only lead to the item's own page (ПВ-24, ПВ-36): they send nothing but reads.
    fireEvent.click(screen.getByRole("button", { name: "Підтвердити: Перекази на підтвердження" }));
    expect(calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/apply"))).toEqual([]);
    expect(screen.getByRole("link", { name: "Імпортувати ще" }).getAttribute("href")).toBe("#/import");
    expect(screen.getByRole("link", { name: "До транзакцій" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
  });

  it("IMP-08@poc FR 11: the card payments recorded as transfers are shown when there are some, in their plural form", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", {
          followUp: {
            cardPaymentTransfers: 2,
            transferProposals: { count: 1, more: false },
            uncategorized: 1,
          },
        }),
      }),
    });
    renderAt(at, client);
    expect(await screen.findByText("2 платежі на картку записано як перекази")).toBeTruthy();
    const list = await screen.findByRole("region", { name: /^Лишилось вирішити/ });
    expect(await within(list).findByText("1 пара")).toBeTruthy();
    expect(within(list).getByText("1 транзакція")).toBeTruthy();
  });

  it("IMP-08@poc FR 11: no pairs and nothing without a category — the lines say 0 and offer no link; a capped read says «понад»", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", {
          followUp: {
            cardPaymentTransfers: 0,
            transferProposals: { count: 0, more: false },
            uncategorized: 0,
          },
        }),
      }),
    });
    const { unmount } = renderAt(at, client);
    expect(await screen.findByText("Вирішувати нічого")).toBeTruthy();
    // FR 14: a tile with 0 is not pressable.
    expect(screen.getByRole("region", { name: "Пар на підтвердження: 0" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Пар на підтвердження/ })).toBeNull();
    unmount();

    armApply(BATCH);
    const capped = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", {
          followUp: {
            cardPaymentTransfers: 0,
            transferProposals: { count: 500, more: true },
            uncategorized: 12,
          },
        }),
      }),
    });
    renderAt(at, capped.client);
    expect(await screen.findByRole("link", { name: "Пар на підтвердження: понад 500" })).toBeTruthy();
  });

  it("IMP-08@poc FR 11: created counts the rows written as new ones, merged with a manual one or flagged «Можливий дубль»; skipped the two kinds of duplicate", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", {
          result: {
            counts: {
              import: 5,
              repeat: 1,
              merge: 2,
              "possible-duplicate": 3,
              replace: 4,
              duplicate: 6,
              "already-imported": 7,
              excluded: 9,
            },
          },
        }),
      }),
    });
    renderAt(at, client);
    // Written = created (5 + 1 + 2 + 3 = 11) + replaced (4) (IMP-08@main-flows FR 14).
    expect(await screen.findByRole("region", { name: "Транзакцій записано: 15" })).toBeTruthy();
    const tiles = screen.getByRole("list", { name: "Підсумок імпорту" });
    const n = (label: string) =>
      within(tiles).getByText(label).parentElement!.querySelector("b")!.textContent;
    expect(n("Пропущено дублів")).toBe("13");
    expect(plain(screen.getByText(/«в обробці»/).textContent)).toContain("4 транзакції «в обробці»");
    // No row the bank marked «Невдала»: no such count.
    expect(within(tiles).queryByText("Невдалих, не створено")).toBeNull();
  });

  it("IMP-08@poc AC10: rows the bank marked «Невдала» are counted apart in «Невдалих, не створено», not in «Створено»", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", { result: { counts: { import: 5, failed: 2 } } }),
      }),
    });
    renderAt(at, client);
    // The failed rows are not written: the tile counts the 5 created ones only.
    expect(await screen.findByRole("region", { name: "Транзакцій записано: 5" })).toBeTruthy();
    expect(extra("Невдалих, не створено")).toBe("2");
  });

  it("IMP-01@poc FR 16 (#1251): rows where a «Невдала» row reversed a «в обробці» one are counted in «Скасовано «в обробці»», not in «Створено»", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", { result: { counts: { import: 5, failed: 3, revert: 2 } } }),
      }),
    });
    renderAt(at, client);
    expect(await screen.findByRole("region", { name: "Транзакцій записано: 5" })).toBeTruthy();
    const tiles = screen.getByRole("list", { name: "Підсумок імпорту" });
    expect([extra("Невдалих, не створено"), extra("Скасовано «в обробці»")]).toEqual(["3", "2"]);
    // Readable as text, not by colour: the count's accessible text carries label and number.
    expect(within(tiles).getByText("Скасовано «в обробці»").parentElement!.textContent).toBe(
      "Скасовано «в обробці»2",
    );
  });

  it("IMP-01@poc FR 16 (#1251): no reversed row — no «Скасовано «в обробці»» tile; zero is not shown", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", { result: { counts: { import: 5, revert: 0 } } }),
      }),
    });
    renderAt(at, client);
    await screen.findByRole("region", { name: "Транзакцій записано: 5" });
    // Nothing to show under the tiles: no list and no box.
    expect(screen.queryByRole("list", { name: "Підсумок імпорту" })).toBeNull();
    expect(screen.queryByText("Скасовано «в обробці»")).toBeNull();
  });

  it("IMP-01@poc FR 16 (#1251): the tile label exists in uk and en", () => {
    expect(uk["importResult.tile.reverted"]).toBe("Скасовано «в обробці»");
    expect(en["importResult.tile.reverted"]).toBe("Pending reversed");
  });
});

describe("FLW-10@poc AC2 — «Завантажити файл помилок» after «Застосувати»", () => {
  const historyFile = (fileId: string, fileName: string, errorRows: number) => ({
    fileId,
    fileName,
    accountId: null,
    recipe: null,
    engineVersion: "2",
    profileSetVersion: "7",
    reconciliation: "agrees",
    errorRows,
  });
  const history = (errors1: number, errors2: number, batchId = BATCH): Reply => ({
    status: 200,
    body: {
      items: [
        {
          batch: { id: batchId, name: null, state: "applied", rollbackUntil: FUTURE },
          appliedAt: "2026-11-02T11:00:00Z",
          author: "you",
          counts: COUNTS,
          files: [historyFile(F1, NAME1, errors1), historyFile(F2, NAME2, errors2)],
        },
      ],
      nextCursor: null,
    },
  });
  const LINK1 = `POST /v1/import/batches/${BATCH}/files/${F1}/errors/link`;

  it("FLW-10@poc AC2: after the apply the result offers «Завантажити файл помилок» for the file with 10 error rows; it opens the signed link in the interface language", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { client, calls } = api({
      "GET /v1/import/history": () => history(10, 0),
      [LINK1]: () => ({ status: 200, body: { token: "ef-1", expiresAt: FUTURE, rows: 10 } }),
    });
    renderAt(at, client);
    const section = await screen.findByRole("region", { name: "Файли помилок" });
    expect(posts(calls, "/apply")).toHaveLength(1);
    expect(plain(section.textContent)).toContain("Рядків у файлі помилок: 10");
    // Only the file with error rows has the button; one file — the board's own words.
    const buttons = within(section).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["Завантажити файл помилок"]);
    expect(within(section).getByText(/перед від’ємною сумою стоїть апостроф/)).toBeTruthy();
    fireEvent.click(buttons[0]!);
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0]![0])).toMatch(/\/v1\/import\/error-files\/ef-1\?locale=uk$/);
    expect(posts(calls, `/files/${F1}/errors/link`)).toHaveLength(1);
    opened.mockRestore();
  });

  it("FLW-10@poc AC2: two files with error rows get a button each, named by the file; a batch with no error rows has none", async () => {
    const both = api({ "GET /v1/import/history": () => history(10, 2) });
    const { unmount } = renderAt(at, both.client);
    const section = await screen.findByRole("region", { name: "Файли помилок" });
    const buttons = within(section).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      `Завантажити файл помилок: ${NAME1}`,
      `Завантажити файл помилок: ${NAME2}`,
    ]);
    expect(buttons.map((b) => b.textContent)).toEqual(["Завантажити", "Завантажити"]);
    unmount();
    armApply(BATCH);
    const none = api({ "GET /v1/import/history": () => history(0, 0) });
    renderAt(at, none.client);
    await screen.findByRole("region", { name: /^Транзакцій записано/ });
    await waitFor(() => expect(none.calls.some((c) => c.path === "/v1/import/history")).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole("region", { name: "Файли помилок" })).toBeNull();
    expect(screen.queryByText(/файл помилок/i)).toBeNull();
  });

  it("FLW-10@poc AC2: several files with error rows name the total not taken, the number of files and each file's count", async () => {
    const { client } = api({ "GET /v1/import/history": () => history(10, 2) });
    renderAt(at, client);
    const section = await screen.findByRole("region", { name: "Файли помилок" });
    const text = plain(section.textContent);
    expect(text).toContain("Не взято рядків через помилки: 12. Файлів із такими рядками: 2.");
    const items = within(section).getAllByRole("listitem");
    expect(items.map((li) => plain(li.textContent))).toEqual([
      expect.stringContaining(`${NAME1} Рядків у файлі помилок: 10`),
      expect.stringContaining(`${NAME2} Рядків у файлі помилок: 2`),
    ]);
  });

  it.each([
    [5, 5],
    [7, 5],
  ])(
    "FLW-10@poc AC2: of %i files with error rows %i are listed at once; «Показати всі» stands only for a longer list and shows the rest",
    async (total, first) => {
      const files = Array.from({ length: total }, (_, i) =>
        historyFile(`00000000-0000-4000-8000-0000000000${String(i + 10)}`, `fail-${i + 1}.csv`, 1),
      );
      const answer = history(1, 1);
      const { body } = answer as { body: { items: { files: unknown[] }[] } };
      body.items[0]!.files = files;
      const { client } = api({ "GET /v1/import/history": () => answer });
      renderAt(at, client);
      const section = await screen.findByRole("region", { name: "Файли помилок" });
      const downloads = () => within(section).getAllByRole("button", { name: /^Завантажити файл помилок: / });
      expect(downloads()).toHaveLength(first);
      expect(plain(section.textContent)).toContain(`Файлів із такими рядками: ${total}.`);
      const more = within(section).queryByRole("button", { name: `Показати всі (${total})` });
      if (total === first) {
        expect(more).toBeNull();
        return;
      }
      // «Завантажити» of the done list still lands on the first file's button.
      expect(section.querySelector("button")).toBe(downloads()[0]);
      fireEvent.click(more!);
      expect(downloads()).toHaveLength(total);
      expect(document.activeElement).toBe(downloads()[first]);
      expect(within(section).queryByRole("button", { name: /^Показати всі/ })).toBeNull();
    },
  );

  it("FLW-10@poc AC2: when the history cannot be read every file gets the button, and a file without error rows is told so", async () => {
    const { client } = api({
      "GET /v1/import/history": () => problem(500, "INTERNAL"),
      [LINK1]: () => problem(404, "NOT_FOUND"),
    });
    renderAt(at, client);
    const section = await screen.findByRole("region", { name: "Файли помилок" });
    expect(within(section).getAllByRole("button")).toHaveLength(2);
    // The counts are unknown, so no total of rows not taken is said.
    expect(plain(section.textContent)).not.toContain("Не взято рядків");
    fireEvent.click(within(section).getByRole("button", { name: `Завантажити файл помилок: ${NAME1}` }));
    expect((await within(section).findByRole("alert")).textContent).toBe(
      `У файлі ${NAME1} немає рядків з помилками.`,
    );
  });

  it("FLW-10@poc AC2: the error file reads in English too", async () => {
    const { client } = api({ "GET /v1/import/history": () => history(10, 0) });
    window.location.hash = at;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <HideAmountsProvider initialHidden={false}>
            <ResultStep batchId={BATCH} />
          </HideAmountsProvider>
        </AuthApiProvider>
      </I18nProvider>,
    );
    const section = await screen.findByRole("region", { name: "Error files" });
    expect(within(section).getByRole("button", { name: "Download the error file" })).toBeTruthy();
    expect(plain(section.textContent)).toContain("Rows in the error file: 10");
  });
});

describe("IMP-04@poc FR 7 — a batch applied before is not applied again", () => {
  it("IMP-04@poc FR 7, IMP-08@poc FR 1: the same address after a reload shows the stored result and sends no apply", async () => {
    const { client, calls } = api({}, "applied");
    renderAt(at, client);
    expect(await resultShown()).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(0);
    // Scoped to the live region that holds the notice: ResultStep has several role="status" regions (intro in the
    // loading / failed states, this banner, the roll-back note), so a bare getByRole("status") is ambiguous (#1245).
    const banner = screen.getByText(/Імпорт уже застосовано/).closest('[role="status"]');
    expect(banner?.textContent).toMatch(/Імпорт уже застосовано .+ Ось його результат\./);
    expect(screen.getByRole("region", { name: /^Транзакцій записано/ })).toBeTruthy();
  });

  it("IMP-04@poc FR 7: an apply that returns the stored result (first: false) says the batch was applied already", async () => {
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () => ({ status: 200, body: applied(false) }),
    });
    renderAt(at, client);
    expect(await screen.findByText(/Імпорт уже застосовано/)).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(1);
  });

  it("IMP-08@poc FR 1: the wizard's steps show «Готово» as the current one", async () => {
    const { client } = api();
    renderAt(at, client);
    await resultShown();
    const steps = screen.getByRole("list", { name: "Кроки імпорту" });
    expect(steps.querySelector('[aria-current="step"]')?.textContent).toContain("Готово");
  });
});

describe("IMP-08@poc FR 16 — loading, applying, errors", () => {
  it("IMP-08@poc FR 16: while the apply runs the step says so and is busy; the outcome follows", async () => {
    let release: (r: Reply) => void = () => undefined;
    const gate = new Promise<Reply>((r) => (release = r));
    const { client } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => gate });
    const { container } = renderAt(at, client);
    expect(await screen.findByRole("heading", { name: "Застосовуємо імпорт…" })).toBeTruthy();
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(screen.queryByText("Створено")).toBeNull();
    release({ status: 200, body: applied() });
    expect(await resultShown()).toBeTruthy();
  });

  it("IMP-08@poc FR 16: a failed apply shows the API's code and «Спробувати ще раз»; the retry applies and shows the outcome", async () => {
    let n = 0;
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () =>
        ++n === 1 ? problem(500, "INTERNAL") : { status: 200, body: applied() },
    });
    renderAt(at, client);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Не вдалося застосувати імпорт.");
    expect(alert.textContent).toContain(SUPPORT_ID);
    expect(screen.getByText("Повторна спроба безпечна: імпорт буде застосовано лише один раз.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await resultShown()).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(2);
  });

  it("IMP-08@poc FR 16: a lost connection on the apply says so and offers the retry", async () => {
    let n = 0;
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () =>
        ++n === 1 ? "network" : { status: 200, body: applied() },
    });
    renderAt(at, client);
    expect((await screen.findByRole("alert")).textContent).toContain("Перевірте з'єднання.");
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await resultShown()).toBeTruthy();
  });

  it("IMP-08@poc FR 16: the apply went through but the result cannot be read — the retry reads it and does not apply again", async () => {
    let reads = 0;
    const { client, calls } = api({
      [`GET /v1/import/batches/${BATCH}`]: () => ({
        status: 200,
        body: detail(reads === 0 ? "needs-review" : "applied"),
      }),
      [`GET /v1/import/batches/${BATCH}/result`]: () =>
        ++reads === 1 ? problem(500, "INTERNAL") : { status: 200, body: resultOf() },
    });
    renderAt(at, client);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Імпорт застосовано, але не вдалося завантажити його результат.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await resultShown()).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(1);
  });

  it("IMP-08@poc FR 16: the batch cannot be read — an error with the code and a retry; an unknown batch is «не знайдено»", async () => {
    const { client } = api({ [`GET /v1/import/batches/${BATCH}`]: () => problem(500, "INTERNAL") });
    const first = renderAt(at, client);
    expect((await screen.findByRole("alert")).textContent).toContain("Не вдалося завантажити імпорт.");
    first.unmount();
    const gone = api({ [`GET /v1/import/batches/${BATCH}`]: () => problem(404, "NOT_FOUND") });
    renderAt(at, gone.client);
    expect(await screen.findByText("Імпорт не знайдено")).toBeTruthy();
    expect(posts(gone.calls, "/apply")).toHaveLength(0);
  });

  it("IMP-08@poc FR 16: a cancelled batch has no result, and one not read yet leads back to the files; neither is applied", async () => {
    const cancelled = api({}, "cancelled");
    const a = renderAt(at, cancelled.client);
    expect(await screen.findByText("Імпорт скасовано")).toBeTruthy();
    expect(posts(cancelled.calls, "/apply")).toHaveLength(0);
    a.unmount();
    const early = api({}, "uploaded");
    renderAt(at, early.client);
    expect(await screen.findByText("Імпорт ще не розібрано")).toBeTruthy();
    expect(screen.getByRole("link", { name: "До файлів" }).getAttribute("href")).toBe(`#/import/${BATCH}`);
    expect(posts(early.calls, "/apply")).toHaveLength(0);
  });

  // IMP-08@main-flows FR 13 replaces the one text of IMPORT_NOT_READY with the reason read from the batch's readiness.
  it("IMP-05@poc FR 11, IMP-08@main-flows FR 13: a batch that is not ready is refused and leads back to the review", async () => {
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () => problem(409, "IMPORT_NOT_READY"),
    });
    renderAt(at, client);
    expect(await screen.findByText("Імпорт ще не застосовано")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Назад до перевірки" }).getAttribute("href")).toBe(
      `#/import/${BATCH}/review`,
    );
    expect(screen.queryByText("Імпорт завершено")).toBeNull();
    expect(screen.queryByText(/Повторна спроба безпечна/)).toBeNull();
  });

  it("IMP-08@poc FR 16: a batch too large, an unsupported one, a closed account and a changed state each have their own words", async () => {
    const cases: [string, number, RegExp][] = [
      ["IMPORT_PLAN_TOO_LARGE", 422, /забагато транзакцій для одного застосування/],
      ["IMPORT_APPLY_UNSUPPORTED", 409, /йому потрібен крок, якого ще немає/],
      ["ACCOUNT_CLOSED", 409, /Рахунок імпорту закрито/],
      ["BATCH_STATE_CONFLICT", 409, /Стан імпорту змінився/],
    ];
    for (const [code, status, text] of cases) {
      armApply(BATCH);
      const { client } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => problem(status, code) });
      const view = renderAt(at, client);
      expect((await screen.findByRole("alert")).textContent).toMatch(text);
      if (code === "ACCOUNT_CLOSED")
        expect(screen.getByRole("link", { name: "До файлів" }).getAttribute("href")).toBe(
          `#/import/${BATCH}`,
        );
      view.unmount();
    }
  });
});

describe("IMP-08@main-flows FR 13: an apply answered «stopped»", () => {
  it("IMP-08@main-flows FR 13, AC: the step offers «Застосувати» again, and it applies", async () => {
    armApply(BATCH);
    let calls = 0;
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () =>
        calls++ === 0 ? problem(409, "IMPORT_APPLY_STOPPED") : { status: 200, body: applied() },
    });
    renderAt(at, client);
    expect(await screen.findByRole("heading", { name: "Імпорт зупинено" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Застосувати" }));
    await waitFor(() => expect(calls).toBe(2));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Імпорт зупинено" })).toBeNull());
  });
});

describe("IMP-05@poc FR 11, IMP-01@poc FR 11 — a refused apply (all rows or none)", () => {
  const rows = [
    { path: `files[${F1}].rows[14]`, issue: "unreadable" },
    { path: `files[${F2}].rows[3]`, issue: "too-precise" },
    { path: `files[${F2}]`, issue: "account" },
    { path: "batchId", issue: "currency" },
    { path: `files[${F1}].rows[20]`, issue: "some-new-issue" },
  ];

  it("IMP-05@poc FR 11: IMPORT_ROWS_REFUSED lists the rows with the file, the number and the reason, nothing is shown as applied", async () => {
    const { client } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => refused(rows) });
    renderAt(at, client);
    expect(await screen.findByRole("heading", { name: "Імпорт не застосовано" })).toBeTruthy();
    const banner = screen.getByRole("alert");
    expect(banner.textContent).toContain("не записано нічого");
    expect(banner.textContent).toContain(SUPPORT_ID);
    expect(screen.getByRole("heading", { name: "Рядки з проблемами · 5" })).toBeTruthy();
    const items = screen.getAllByRole("listitem").filter((li) => li.classList.contains("imp-result-issue"));
    expect(items.map((li) => plain(li.textContent))).toEqual([
      `${NAME1} · рядок 14Не вдалося прочитати дату або суму.`,
      `${NAME2} · рядок 3У сумі більше знаків після коми, ніж дозволяє валюта.`,
      `${NAME2}Рядок належить іншому рахунку.`,
      "Увесь імпортУ рядка немає валюти.",
      `${NAME1} · рядок 20Рядок не пройшов перевірку. (some-new-issue)`,
    ]);
    expect(screen.queryByText("Створено")).toBeNull();
    expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
  });

  it("IMP-01@poc FR 11: a row that misses its date, its amount or both is told in words, not as a code", async () => {
    const missing = ["no-date", "no-amount", "no-date-amount"].map((issue, i) => ({
      path: `files[${F1}].rows[${i + 2}]`,
      issue,
    }));
    const { client } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => refused(missing) });
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Імпорт не застосовано" });
    const items = screen.getAllByRole("listitem").filter((li) => li.classList.contains("imp-result-issue"));
    expect(items.map((li) => plain(li.textContent))).toEqual([
      `${NAME1} · рядок 2Не вдалося прочитати дату.`,
      `${NAME1} · рядок 3Не вдалося прочитати суму.`,
      `${NAME1} · рядок 4Не вдалося прочитати ні дату, ні суму.`,
    ]);
  });

  it("IMP-05@poc FR 11: the way back is the review; the retry applies again and shows the outcome when it goes through", async () => {
    let n = 0;
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () =>
        ++n === 1 ? refused(rows) : { status: 200, body: applied() },
    });
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Імпорт не застосовано" });
    expect(screen.getByRole("link", { name: "Назад до перевірки" }).getAttribute("href")).toBe(
      `#/import/${BATCH}/review`,
    );
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await resultShown()).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(2);
  });

  it("IMP-01@poc FR 11: a refusal of more rows than it names counts them all, says the first 20 and offers to leave them out", async () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      path: `${F1}:${i + 2}`,
      issue: ["no-date", "no-amount", "no-date-amount"][i % 3]!,
    }));
    const reply = refused(rows);
    let skipped = false;
    const lines = Array.from({ length: 23 }, (_, i) => i + 2);
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
        skipped = (c.body as { decisions: { action: string }[] }).decisions[0]!.action === "exclude";
        return { status: 200, body: { saved: 23 } };
      },
      [`POST /v1/import/batches/${BATCH}/apply`]: () => ({
        ...(reply as { status: number }),
        body: { ...((reply as { body: unknown }).body as Record<string, unknown>), refusedRows: 23 },
      }),
      [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ({
        status: 200,
        body: {
          rowCount: skipped ? 0 : 23,
          files: [{ fileId: F1, rows: skipped ? [] : lines, leftOut: skipped ? lines : [] }],
          accounts: [],
        },
      }),
    });
    renderAt(at, client);
    const skip = await screen.findByRole("button", {
      name: /Пропустити всі рядки з помилкою \(23\s+рядки\)/,
    });
    const list = () => screen.queryByRole("heading", { name: "Рядки з проблемами · 23" });
    // The action is above the rows, never below a long list.
    expect(skip.compareDocumentPosition(list()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const text = plain(document.body.textContent ?? "");
    expect(text).toContain("Показано перші 20.");
    expect(text).toContain("Не вдалося прочитати дату.");
    expect(text).toContain("Не вдалося прочитати суму.");
    expect(text).toContain("Не вдалося прочитати ні дату, ні суму.");
    expect(text).toContain("застосуйте імпорт знову");
    fireEvent.click(skip);
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Пропустити" }));
    expect(await screen.findByText(/Пропущено: 23\s+рядки/)).toBeTruthy();
    expect(list()).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    fireEvent.click(await screen.findByRole("button", { name: /Повернути пропущені рядки/ }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Повернути" }));
    await waitFor(() => expect(list()).toBeTruthy());
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(posts(calls, "/decisions")).toHaveLength(2);
  });

  it("IMP-08@poc FR 16: a long list of refused rows is shown 50 at a time", async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({
      path: `files[${F1}].rows[${i + 1}]`,
      issue: "unreadable",
    }));
    const { client } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => refused(many) });
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рядки з проблемами · 120" });
    const shown = () => document.querySelectorAll(".imp-result-issue").length;
    expect(shown()).toBe(50);
    expect(screen.getByText("Показано 50 з 120")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Показати ще" }));
    expect(shown()).toBe(100);
    fireEvent.click(screen.getByRole("button", { name: "Показати ще" }));
    expect(shown()).toBe(120);
    expect(screen.queryByRole("button", { name: "Показати ще" })).toBeNull();
  });
});

describe("IMP-16@poc FR 4, IMP-04@poc FR 8 — the counts in the rollback dialog (#722 C)", () => {
  const openDialog = async (over: Handlers = {}) => {
    const h = api(over);
    renderAt(at, h.client);
    await resultShown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    return { ...h, dialog: await screen.findByRole("dialog", { name: /^Скасувати імпорт від / }) };
  };
  const confirm = (d: HTMLElement) => within(d).getByRole("button", { name: "Скасувати імпорт" });

  it("IMP-16@poc FR 2: «Відкотити імпорт?» of the history tab says in plain words what happens to the transactions and the balances", async () => {
    const { client } = api();
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={client}>
          <RollbackDialog
            batchId={BATCH}
            open
            rolling={false}
            failure={null}
            onClose={() => undefined}
            onRollback={() => Promise.resolve(true)}
          />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const text = plain((await screen.findByRole("dialog", { name: "Відкотити імпорт?" })).textContent);
    expect(text).toContain(
      "Транзакції імпорту буде скасовано: вони зникнуть зі списків, бюджету й звітів, а залишки рахунків перерахуються без них.",
    );
    expect(text).not.toMatch(/сторн|проводок/);
  });

  it("IMP-16@poc FR 4: while the counts load the dialog says so and «Відкотити» is inactive; then it shows N to roll back and M kept (changed by hand), read from GET …/rollback (FLW-10@poc AC7)", async () => {
    let release!: (r: Reply) => void;
    const pending = new Promise<Reply>((r) => (release = r));
    const { dialog, calls } = await openDialog({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () => pending,
    });
    expect(within(dialog).getByText("Рахуємо, скільки транзакцій буде відкочено…")).toBeTruthy();
    expect(confirm(dialog).getAttribute("aria-disabled")).toBe("true");
    release(countsReply());
    expect(await within(dialog).findByText("Транзакцій з цих файлів: 78")).toBeTruthy();
    expect(within(dialog).getByText("Лишаться змінені вами: 2")).toBeTruthy();
    expect(within(dialog).getByText("Сторони переказів (1) лишаються в обох випадках.")).toBeTruthy();
    expect(confirm(dialog).getAttribute("aria-disabled")).not.toBe("true");
    // One read for the line «Зникнуть: …» (IMP-16@main-flows FR 6) and one when the dialog opened.
    expect(calls.filter((c) => c.method === "GET" && c.path.endsWith("/rollback"))).toHaveLength(2);
  });

  it("IMP-04@poc FR 8: with «Залишити змінені вручну» off the dialog counts the changed ones too — 80 to roll back; no transfers line when there are none", async () => {
    const { dialog } = await openDialog({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () =>
        countsReply({ transactions: 78, changed: 2, transfers: 0 }),
    });
    await within(dialog).findByText("Транзакцій з цих файлів: 78");
    expect(within(dialog).queryByText(/Сторони переказів/)).toBeNull();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }));
    expect(within(dialog).getByText("Транзакцій з цих файлів: 80")).toBeTruthy();
    expect(within(dialog).queryByText(/Лишаться змінені вами/)).toBeNull();
  });

  it("IMP-16@poc FR 7: when later batches skipped rows as duplicates the dialog warns with their number and that the rows are created after the rollback; none skipped — no warning", async () => {
    const { dialog } = await openDialog({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () =>
        countsReply({ transactions: 78, changed: 2, transfers: 0, skippedLater: 10 }),
    });
    const warning =
      "Пізніші імпорти пропустили як дублі рядки: 10. Після відкату їх буде створено в тих імпортах, щоб транзакції не зникли; для транзакцій, що лишаються, рядки не створюються.";
    expect(await within(dialog).findByText(warning)).toBeTruthy();
    // The same with the box on and off: the number is the server's, the sentence says what stays.
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }));
    expect(within(dialog).getByText(warning)).toBeTruthy();
  });

  it("IMP-16@poc FR 7: no later batch skipped a row — the dialog has no such line", async () => {
    const { dialog } = await openDialog();
    await within(dialog).findByText("Транзакцій з цих файлів: 78");
    expect(within(dialog).queryByText(/Пізніші імпорти/)).toBeNull();
  });

  it("IMP-16@poc FR 4: a failed read shows «Помилка» with «Код: …» and «Спробувати ще раз»; «Відкотити» stays inactive until the counts are read", async () => {
    let fail = true;
    const { dialog } = await openDialog({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () => (fail ? problem(500, "INTERNAL") : countsReply()),
    });
    expect(
      await within(dialog).findByText(/Помилка\. Не вдалося порахувати транзакції до відкату\./),
    ).toBeTruthy();
    expect(confirm(dialog).getAttribute("aria-disabled")).toBe("true");
    fail = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "Спробувати ще раз" }));
    expect(await within(dialog).findByText("Транзакцій з цих файлів: 78")).toBeTruthy();
    expect(confirm(dialog).getAttribute("aria-disabled")).not.toBe("true");
  });

  it("IMP-04@poc AC8: counts that the server no longer gives (`rollback: null`, the 30 days are over) read «Строк скасування минув» (FLW-10@poc AC5)", async () => {
    const { dialog } = await openDialog({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () => countsReply(null),
    });
    expect(await within(dialog).findByText(/Помилка\. Строк скасування минув\./)).toBeTruthy();
    expect(confirm(dialog).getAttribute("aria-disabled")).toBe("true");
  });

  it("IMP-16@poc FR 4: the counts are read again each time the dialog is opened", async () => {
    const { dialog, calls } = await openDialog();
    await within(dialog).findByText("Транзакцій з цих файлів: 78");
    fireEvent.click(within(dialog).getByRole("button", { name: "Не скасовувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    await screen.findByRole("dialog");
    await waitFor(() =>
      // The line reads once on arrival, the dialog once each time it opens.
      expect(calls.filter((c) => c.method === "GET" && c.path.endsWith("/rollback"))).toHaveLength(3),
    );
  });
});

describe("IMP-04@poc FR 8, AC7, AC8 — «Відкотити»", () => {
  it("IMP-04@poc FR 8 and IMP-16@poc FR 4: the line names the 30 days and the moment; «Відкотити партію» opens a dialog with «Залишити змінені вручну» on by default (FLW-10@poc AC4, AC7; FLW-17@poc AC4)", async () => {
    const { client } = api();
    renderAt(at, client);
    await resultShown();
    expect(screen.getByText(/Імпорт можна скасувати до .*\. Зникнуть: транзакцій — 78/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog", { name: /^Скасувати імпорт від / });
    // IMP-16@poc FR 4, AC2 (owner, 2026-11-26): one box «Залишити змінені вручну», on by default.
    expect(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" })).toHaveProperty(
      "checked",
      true,
    );
    expect(within(dialog).queryByRole("radio")).toBeNull();
  });

  it("IMP-04@poc AC7 and IMP-16@poc AC2: «Залишити змінені вручну» on sends the mode keep-changed, then the result shows the batch rolled back with what was rolled back and kept", async () => {
    let rolled = false;
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/rollback`]: () => {
        rolled = true;
        return {
          status: 200,
          body: {
            batch: batchOf("rolled-back"),
            rollback: {
              mode: "keep-changed",
              counts: { rolledBack: 175, kept: 1, transfers: 2, restored: 3 },
              kept: [],
              rolledBackAt: "2026-11-03T10:00:00Z",
            },
            first: true,
          },
        };
      },
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf(rolled ? "rolled-back" : "applied"),
      }),
    });
    renderAt(at, client);
    await resultShown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Транзакцій з цих файлів/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    expect(await screen.findByRole("heading", { name: "Імпорт скасовано" })).toBeTruthy();
    expect(posts(calls, "/rollback").map((c) => c.body)).toEqual([{ mode: "keep-changed" }]);
    expect(screen.getByText("Скасовано транзакцій: 175")).toBeTruthy();
    expect(screen.getByText("Залишено, бо їх змінено: 1")).toBeTruthy();
    expect(screen.getByText("Залишено, бо це частина переказу: 2")).toBeTruthy();
    expect(screen.getByText("Повернуто транзакцій, об’єднаних зі скасованими: 3")).toBeTruthy();
    // Some transactions stay (changed ones, sides of transfers): said first, the consequences in a paragraph
    // of their own, each held to a readable line (ux-guide 11.8).
    const first = screen.getByText("Скасовано не все: частина транзакцій лишилася.");
    const then = screen.getByText(/^Скасовані транзакції зникли/);
    expect([first.nextElementSibling, first.className, then.className]).toEqual([
      then,
      "ws-measure",
      "ws-measure",
    ]);
    // A rolled-back batch has nothing left to do: no tiles of old counts, no pairs, no second rollback.
    expect(screen.queryByText("Створено")).toBeNull();
    expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Пари/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("IMP-04@poc FR 8 and IMP-16@poc FR 4: with «Залишити змінені вручну» off the dialog sends the mode all", async () => {
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/rollback`]: () => ({
        status: 200,
        body: {
          batch: batchOf("rolled-back"),
          rollback: {
            mode: "all",
            counts: { rolledBack: 180, kept: 0, transfers: 0, restored: 0 },
            kept: [],
            rolledBackAt: "2026-11-03T10:00:00Z",
          },
          first: true,
        },
      }),
    });
    renderAt(at, client);
    await resultShown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    await waitFor(() => expect(posts(calls, "/rollback")).toHaveLength(1));
    expect(posts(calls, "/rollback")[0]!.body).toEqual({ mode: "all" });
  });

  it("IMP-16@poc FR 4: «Залишити змінені вручну» is on again each time the dialog opens, after it was switched off and cancelled", async () => {
    const { client } = api();
    renderAt(at, client);
    await resultShown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    let dialog = await screen.findByRole("dialog");
    const box = () => within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" });
    fireEvent.click(box());
    expect(box()).toHaveProperty("checked", false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Не скасовувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    dialog = await screen.findByRole("dialog");
    expect(box()).toHaveProperty("checked", true);
  });

  it("IMP-04@poc AC8, IMP-04@import AC16: after the 30 days the step says «Строк скасування минув» and offers no rollback; the server's refusal reads the same in the dialog (FLW-10@poc AC5)", async () => {
    const expired = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", { batch: batchOf("applied", { rollbackUntil: PAST }) }),
      }),
    });
    const a = renderAt(at, expired.client);
    expect(await screen.findByText("Строк скасування минув.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
    a.unmount();

    armApply(BATCH);
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/rollback`]: () => problem(409, "IMPORT_ROLLBACK_EXPIRED"),
    });
    renderAt(at, client);
    await resultShown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText(/Транзакцій з цих файлів/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати імпорт" }));
    expect(await within(dialog).findByText(/Помилка\. Строк скасування минув\./)).toBeTruthy();
    // The dialog stays open, the batch stays applied.
    expect(screen.getByRole("region", { name: /^Транзакцій записано/ })).toBeTruthy();
  });

  it("IMP-16@import FR 1, AC10: a user who may not cancel sees neither «Скасувати імпорт» nor «Строк скасування минув»", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf("applied", { batch: batchOf("applied", { cancelAllowed: false }) }),
      }),
    });
    renderAt(at, client);
    await resultShown();
    expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
    expect(screen.queryByText("Строк скасування минув.")).toBeNull();
  });

  it("IMP-04@poc FR 8: Escape closes the dialog without a request", async () => {
    const { client, calls } = api();
    renderAt(at, client);
    await resultShown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posts(calls, "/rollback")).toHaveLength(0);
  });

  it("IMP-04@poc FR 8: a batch opened rolled back shows it as rolled back, with no counts of the old apply", async () => {
    const { client, calls } = api(
      { [`GET /v1/import/batches/${BATCH}/result`]: () => ({ status: 200, body: resultOf("rolled-back") }) },
      "rolled-back",
    );
    renderAt(at, client);
    expect(await screen.findByRole("heading", { name: "Імпорт скасовано" })).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(0);
    expect(screen.queryByRole("region", { name: /^Транзакцій записано/ })).toBeNull();
    expect(screen.queryByText(/Імпорт уже застосовано/)).toBeNull();
  });
});

describe("IMP-08@poc FR 14, FR 15 — keyboard, names, long texts, languages", () => {
  it("IMP-08@poc FR 14: every action is a link or a button with a name, reachable by Tab; the target size comes from the shared Button", async () => {
    const { client } = api();
    renderAt(at, client);
    await resultShown();
    for (const name of ["Пар на підтвердження: 4", "Імпортувати ще", "До транзакцій"])
      expect(screen.getByRole("link", { name }).getAttribute("tabindex")).not.toBe("-1");
    const rollback = screen.getByRole("button", { name: "Скасувати імпорт" });
    rollback.focus();
    expect(document.activeElement).toBe(rollback);
  });

  it("IMP-08@poc FR 14: long names and reasons wrap inside their cells and the page does not scroll sideways", () => {
    expect(css).toMatch(/\.imp-result-text[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).toMatch(/\.imp-result-issue[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).toMatch(/\.imp-result-tile-n[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).toMatch(/\.imp-result-tile[^{]*\{[^}]*min-width: 0/s);
    expect(css).not.toMatch(/overflow-x:\s*(scroll|auto)/);
  });

  it("IMP-08@poc FR 14: the step does no money arithmetic — it adds up whole row counts only and has no amount", () => {
    for (const source of sources) {
      expect(source).not.toMatch(/parseFloat|toFixed|Decimal|formatMoney|Number\(.*amount/);
    }
  });

  it("IMP-08@poc FR 15: the step reads in English too: the title, the tiles, the lines and the rollback", async () => {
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
      await screen.findByRole("heading", { name: `Applied · Your data is in ${BRAND_NAME}` }),
    ).toBeTruthy();
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
    expect(screen.getByRole("region", { name: "Transactions written: 179" })).toBeTruthy();
    expect(screen.getByText("Duplicates skipped")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Pairs to confirm: 4" })).toBeTruthy();
    expect(screen.getByRole("region", { name: /^Left to decide/ })).toBeTruthy();
    expect(screen.getByText("No category")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel import" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "To transactions" })).toBeTruthy();
  });

  it("IMP-16@poc FR 7: the warning about rows later batches skipped reads in English too", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () =>
        countsReply({ transactions: 3, changed: 0, transfers: 0, skippedLater: 2 }),
    });
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <HideAmountsProvider initialHidden={false}>
            <ResultStep batchId={BATCH} />
          </HideAmountsProvider>
        </AuthApiProvider>
      </I18nProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Cancel import" }));
    expect(
      await screen.findByText(
        "Later imports skipped rows as duplicates: 2. After the rollback they are created in those imports so the transactions do not vanish; no rows are created for transactions that stay.",
      ),
    ).toBeTruthy();
  });
});

describe("IMP-04@poc FR 8, IMP-16@poc FR 3 — a rolled-back batch seen later, and one still rolling back (#683, #674)", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const rolledBackResult = (rollback: Record<string, unknown>) =>
    resultOf("rolled-back", {
      rollback: {
        mode: "keep-changed",
        rolledBackAt: "2026-11-03T10:00:00Z",
        reversalsPending: 0,
        ...rollback,
      },
    });
  const results = (calls: Call[]) => calls.filter((c) => c.method === "GET" && c.path.endsWith("/result"));

  const ACCOUNT = "00000000-0000-4000-8000-0000000000a7";
  const row = (n: number, over: Record<string, unknown> = {}) => ({
    id: id(n),
    date: "2026-10-05",
    description: `Крамниця «Зразок» ${n}`,
    accountId: ACCOUNT,
    categoryId: null,
    kind: "plain",
    amount: { amount: "-1234.50", currency: "UAH" },
    ...over,
  });
  const listing = (items: unknown[], nextCursor: string | null = null) => ({
    status: 200,
    body: { items, nextCursor, count: items.length, from: null, to: null },
  });
  const LIST = `GET /v1/import/batches/${BATCH}/transactions`;
  const keptApi = (counts: Record<string, number>, over: Handlers = {}) =>
    api(
      {
        [`GET /v1/import/batches/${BATCH}/result`]: () => ({
          status: 200,
          body: rolledBackResult({ counts: { rolledBack: 40, restored: 0, ...counts }, kept: [] }),
        }),
        "GET /v1/accounts": () => ({
          status: 200,
          body: { items: [{ id: ACCOUNT, name: "Картка ··0042", currencies: [] }], nextCursor: null },
        }),
        [LIST]: () => listing([row(1), row(2, { description: null, kind: "transfer" })]),
        ...over,
      },
      "rolled-back",
    );
  const table = () => screen.findByRole("table", { name: "Залишені транзакції" });

  it("IMP-16@poc FR 3, IMP-04@poc FR 8: the kept transactions are a table — date, name linked to the transaction, account, amount; one row each, outside the status", async () => {
    const { client, calls } = keptApi({ kept: 1, transfers: 1 });
    renderAt(at, client);
    const t = await table();
    expect(
      within(t)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Дата", "Опис", "Рахунок", "Сума"]);
    const [, first, second] = within(t).getAllByRole("row");
    expect(plain(first!.textContent)).toContain("5 жовт. 2026");
    expect(plain(first!.textContent)).toContain("Картка ··0042");
    expect(plain(first!.textContent)).toContain("1 234,50");
    expect(within(first!).getByRole("link", { name: "Крамниця «Зразок» 1" }).getAttribute("href")).toContain(
      id(1),
    );
    expect(within(second!).getByRole("link", { name: "Без опису" }).getAttribute("href")).toContain(id(2));
    expect(screen.queryByText(/^і ще/)).toBeNull();
    for (const live of screen.getAllByRole("status")) expect(live.querySelector("table")).toBeNull();
    expect(screen.queryByRole("button", { name: "Показати ще" })).toBeNull();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("IMP-16@poc FR 3: «Показати ще» reaches every kept transaction by cursor; a failed page says so and is tried again", async () => {
    let fail = true;
    const { client, calls } = keptApi(
      { kept: 3, transfers: 0 },
      {
        [LIST]: (_, u) => {
          if (u.searchParams.get("cursor") !== "c1") return listing([row(1), row(2)], "c1");
          if (!fail) return listing([row(3)]);
          fail = false;
          return problem(500, "INTERNAL");
        },
      },
    );
    renderAt(at, client);
    await table();
    fireEvent.click(screen.getByRole("button", { name: "Показати ще" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Не вдалося прочитати");
    fireEvent.click(screen.getByRole("button", { name: "Показати ще" }));
    expect(await screen.findByRole("link", { name: "Крамниця «Зразок» 3" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Показати ще" })).toBeNull();
    // The button is gone: the focus goes to the heading of the list.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Залишені транзакції" })),
    );
    expect(calls.filter((c) => c.path.endsWith("/transactions"))).toHaveLength(3);
  });

  it("IMP-16@poc FR 3: while the list loads the step says so; a failed read offers «Спробувати ще раз», which reads it again", async () => {
    let n = 0;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const { client } = keptApi(
      { kept: 1, transfers: 0 },
      {
        [LIST]: async () => {
          if (++n > 1) return listing([row(1)]);
          await gate;
          return problem(500, "INTERNAL");
        },
      },
    );
    renderAt(at, client);
    expect(await screen.findByText("Завантажуємо залишені транзакції…")).toBeTruthy();
    release();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Не вдалося завантажити залишені транзакції.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Залишені транзакції" }));
    expect(await table()).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("IMP-16@poc FR 3: nothing kept — no «Залишені транзакції» section and no read of the list", async () => {
    const { client, calls } = keptApi({ kept: 0, transfers: 0 });
    renderAt(at, client);
    expect(await screen.findByText(/^Скасовані транзакції зникли/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Залишені транзакції" })).toBeNull();
    expect(screen.queryByText("Залишених транзакцій уже немає.")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(calls.filter((c) => c.path.endsWith("/transactions"))).toEqual([]);
  });

  it("IMP-16@poc FR 3: kept by the count but none in the space any more — «Залишених транзакцій уже немає»", async () => {
    const { client } = keptApi({ kept: 1, transfers: 0 }, { [LIST]: () => listing([]) });
    renderAt(at, client);
    expect(await screen.findByText("Залишених транзакцій уже немає.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("IMP-16@poc FR 3 (#674): while reversals are still written the step says «Партія відкочується» with their number, reads the result again every 3 s and shows «Партію відкочено» when none is left", async () => {
    let pending = 4;
    const { client, calls } = api(
      {
        [`GET /v1/import/batches/${BATCH}/result`]: () => ({
          status: 200,
          body: rolledBackResult({
            counts: { rolledBack: 4, kept: 0, transfers: 0, restored: 0 },
            kept: [],
            reversalsPending: pending,
          }),
        }),
      },
      "rolled-back",
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      renderAt(at, client);
      expect(await screen.findByRole("heading", { name: "Імпорт скасовується" })).toBeTruthy();
      expect(screen.getByText(/Ще скасовуємо транзакції: 4\./)).toBeTruthy();
      expect(screen.queryByText(/Вони не видалені/)).toBeNull();
      // A list that is still changing is neither read nor shown.
      expect(screen.queryByRole("heading", { name: "Залишені транзакції" })).toBeNull();
      expect(calls.filter((c) => c.path.endsWith("/transactions"))).toEqual([]);
      expect(results(calls)).toHaveLength(1);
      pending = 0;
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(await screen.findByRole("heading", { name: "Імпорт скасовано" })).toBeTruthy();
      // IMP-16@poc FR 2: once done, plain words about the transactions and the balances.
      expect(
        screen.getByText(
          "Скасовані транзакції зникли зі списків, бюджету й звітів, залишки рахунків перераховано без них. Вони не видалені й лишаються в історії імпорту.",
        ),
      ).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
    expect(results(calls)).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Оновити" })).toBeNull();
  });

  it("IMP-16@poc FR 3 (#674): the re-reads stop after 20; «Оновити» reads at once and starts them again", async () => {
    const { client, calls } = api(
      {
        [`GET /v1/import/batches/${BATCH}/result`]: () => ({
          status: 200,
          body: rolledBackResult({
            counts: { rolledBack: 4, kept: 0, transfers: 0, restored: 0 },
            kept: [],
            reversalsPending: 4,
          }),
        }),
      },
      "rolled-back",
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
    try {
      renderAt(at, client);
      await screen.findByRole("heading", { name: "Імпорт скасовується" });
      for (let i = 0; i < 25; i++) await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(results(calls)).toHaveLength(21);
      fireEvent.click(screen.getByRole("button", { name: "Оновити" }));
      await act(() => vi.advanceTimersByTimeAsync(0));
      expect(results(calls)).toHaveLength(22);
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(results(calls)).toHaveLength(23);
    } finally {
      vi.useRealTimers();
    }
  });

  it("IMP-16@poc FR 3 (#674): a failed «Оновити» shows the read error with «Спробувати ще раз», which reads the result again", async () => {
    let fail = false;
    const { client } = api(
      {
        [`GET /v1/import/batches/${BATCH}/result`]: () =>
          fail
            ? problem(500, "INTERNAL")
            : {
                status: 200,
                body: rolledBackResult({
                  counts: { rolledBack: 4, kept: 0, transfers: 0, restored: 0 },
                  kept: [],
                  reversalsPending: 4,
                }),
              },
      },
      "rolled-back",
    );
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Імпорт скасовується" });
    fail = true;
    fireEvent.click(screen.getByRole("button", { name: "Оновити" }));
    expect(await screen.findByText(/не вдалося завантажити його результат/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByRole("heading", { name: "Імпорт скасовується" })).toBeTruthy();
  });

  it("IMP-16@poc FR 3 (#674): «Партія відкочується» reads in English too", async () => {
    const { client } = api(
      {
        [`GET /v1/import/batches/${BATCH}/result`]: () => ({
          status: 200,
          body: rolledBackResult({
            counts: { rolledBack: 4, kept: 1, transfers: 0, restored: 0 },
            kept: [id(1)],
            reversalsPending: 2,
          }),
        }),
      },
      "rolled-back",
    );
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <HideAmountsProvider initialHidden={false}>
            <ResultStep batchId={BATCH} />
          </HideAmountsProvider>
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(await screen.findByRole("heading", { name: "The import is being cancelled" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
    expect(screen.getByText(/Transactions still being cancelled: 2\./)).toBeTruthy();
  });
});

// ——— IMP-18@main-flows FR 3 (#1872): the new doubtful pairs the apply returns with 409 `new-pair` ———

const conflict = (errors: { path: string; issue: string }[] | undefined): Reply => ({
  status: 409,
  body: {
    type: "urn:willowsum:problem:batch_state_conflict",
    title: "BATCH_STATE_CONFLICT",
    status: 409,
    code: "BATCH_STATE_CONFLICT",
    supportId: SUPPORT_ID,
    ...(errors ? { errors: errors.map((e) => ({ in: "path", ...e })) } : {}),
  },
  headers: { "content-type": "application/problem+json" },
});
const NEW = [
  { path: `files[${F1}].rows[14]`, issue: "new-pair" },
  { path: `files[${F2}].rows[3]`, issue: "new-pair" },
  { path: `files[${F2}].rows[9]`, issue: "new-pair" },
];

describe("IMP-18@main-flows FR 3 — new pairs after the apply (web)", () => {
  it("IMP-18@main-flows FR 3: the apply refused with 409 `new-pair` shows the pairs by file and row, writes nothing and leads to «Вирішити пари»", async () => {
    const { client } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => conflict(NEW) });
    renderAt(at, client);
    const heading = await screen.findByRole("heading", { name: "З’явилися нові сумнівні пари" });
    // Focus goes to the heading, so a screen reader reads what happened first.
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByRole("status").textContent).toContain("Нічого не записано");
    expect(screen.getByRole("heading", { name: "Пари, які чекають на ваше рішення · 3" })).toBeTruthy();
    const items = document.querySelectorAll(".imp-result-issue");
    expect([...items].map((li) => plain(li.textContent))).toEqual([
      `${NAME1} · рядок 14`,
      `${NAME2} · рядок 3`,
      `${NAME2} · рядок 9`,
    ]);
    expect(screen.getByRole("link", { name: "Вирішити пари" }).getAttribute("href")).toBe(
      `#/import/${BATCH}/review`,
    );
    expect(screen.queryByText("Створено")).toBeNull();
    expect(screen.queryByRole("button", { name: "Скасувати імпорт" })).toBeNull();
    // The pairs wait for the review step, which shows them (`QuestionsStep`).
    expect(peekNewPairs(BATCH)).toEqual([
      { fileId: F1, row: 14 },
      { fileId: F2, row: 3 },
      { fileId: F2, row: 9 },
    ]);
  });

  it("IMP-18@main-flows FR 3: a 409 without `new-pair` rows stays the plain «стан партії змінився» error with «Спробувати ще раз»", async () => {
    let n = 0;
    const { client, calls } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () =>
        ++n === 1 ? conflict(undefined) : { status: 200, body: applied() },
    });
    renderAt(at, client);
    expect(await screen.findByText(/Стан імпорту змінився/)).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "З’явилися нові сумнівні пари" })).toBeNull();
    expect(peekNewPairs(BATCH)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await resultShown()).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(2);
  });

  it("IMP-18@main-flows FR 3: the texts exist in English too", async () => {
    const { client } = api({ [`POST /v1/import/batches/${BATCH}/apply`]: () => conflict(NEW.slice(0, 1)) });
    window.location.hash = at;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ResultStep batchId={BATCH} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(await screen.findByRole("heading", { name: "New doubtful pairs appeared" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Decide the pairs" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Pairs waiting for your decision · 1" })).toBeTruthy();
  });
});

describe("IMP-04@main-flows FR 4 — a re-imported table's «Взяти» and «Прибрати» go before the apply", () => {
  const T1 = "00000000-0000-4000-8000-0000000000a1";
  const T2 = "00000000-0000-4000-8000-0000000000a2";
  const ACC = "00000000-0000-4000-8000-0000000000c1";
  const FP = "s1:0123456789:20260316:0123456789:0123456789:0123456789:0";
  const sheet = (date: string, amount: string, description: string) => ({
    date,
    amount: { amount, currency: "EUR" },
    description,
    category: null,
  });
  const COMPARED = {
    status: 200,
    body: {
      reimport: true,
      rows: [
        {
          row: 2,
          accountId: ACC,
          kind: "unchanged",
          of: T2,
          fingerprint: FP,
          sheet: sheet("2026-03-13", "-45", "Кава"),
        },
        {
          row: 3,
          accountId: ACC,
          kind: "changed",
          of: T1,
          field: "amount",
          take: "sheet",
          yourChange: false,
          fingerprint: FP,
          sheet: sheet("2026-03-16", "-82", "Аптека"),
        },
        { row: 4, accountId: ACC, kind: "new", fingerprint: FP, sheet: sheet("2026-03-20", "-30", "Хліб") },
      ],
      missing: [{ transactionId: "00000000-0000-4000-8000-0000000000a3", accountId: ACC, decision: "keep" }],
      counts: { all: 4, changed: 1, new: 1, missing: 1, unchanged: 1 },
    },
  };

  it("IMP-04@main-flows FR 4: the changed row's default «Як у таблиці» and the person's «Прибрати» are sent once, then the batch is applied", async () => {
    holdPicks(BATCH, F1, new Map([["missing:00000000-0000-4000-8000-0000000000a3", "remove"]]));
    const { client, calls } = api({
      [`GET /v1/import/batches/${BATCH}/files/${F1}/comparison`]: () => COMPARED,
      [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
        status: 200,
        body: { ready: true, refusals: [], codes: [], files: [] },
      }),
      "POST /v1/import/sheet-decisions": () => ({ status: 200, body: { applied: 2 } }),
    });
    renderAt(at, client, { strict: true });
    expect(await resultShown()).toBeTruthy();
    const order = calls.filter((c) => c.method === "POST").map((c) => c.path);
    expect(order).toEqual(["/v1/import/sheet-decisions", `/v1/import/batches/${BATCH}/apply`]);
    expect(posts(calls, "/sheet-decisions")[0]!.body).toEqual({
      decisions: [
        {
          kind: "take",
          transactionId: T1,
          fingerprint: FP,
          take: "sheet",
          amount: { amount: "-82", currency: "EUR" },
        },
        { kind: "remove", transactionId: "00000000-0000-4000-8000-0000000000a3" },
      ],
    });
  });

  it("IMP-04@main-flows FR 4: decisions the server refuses stop before the apply — nothing is applied, the step says so", async () => {
    const { client, calls } = api({
      [`GET /v1/import/batches/${BATCH}/files/${F1}/comparison`]: () => COMPARED,
      [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
        status: 200,
        body: { ready: true, refusals: [], codes: [], files: [] },
      }),
      "POST /v1/import/sheet-decisions": () => problem(409, "TRANSACTION_MERGED"),
    });
    renderAt(at, client);
    expect(await screen.findByText(/Не вдалося застосувати імпорт/)).toBeTruthy();
    expect(posts(calls, "/apply")).toHaveLength(0);
  });
});

describe("DS-14@accounts FR 12 — every footer of «Результат» is the pinned action bar", () => {
  /** The names of the buttons of the one pinned bar, in their order. */
  const inBar = () => {
    const group = screen.getByRole("group", { name: "Дії майстра" });
    expect(group.parentElement!.classList.contains("ws-action-bar")).toBe(true);
    expect(document.querySelectorAll(".ws-action-bar")).toHaveLength(1);
    return [...group.querySelectorAll("a, button")].map((b) => b.textContent);
  };
  const withApply = (reply: Reply) => ({ [`POST /v1/import/batches/${BATCH}/apply`]: () => reply });

  it("DS-14@accounts AC10, SCR-02 «Майстер»: before the apply — «Назад до перевірки» and «Застосувати»", async () => {
    takeApplyIntent(BATCH);
    renderAt(at, api().client);
    await screen.findByRole("button", { name: "Застосувати" });
    expect(inBar()).toEqual(["Назад до перевірки", "Застосувати"]);
  });

  it("DS-14@accounts AC10, SCR-02 «Майстер»: a closed account — «До файлів»", async () => {
    renderAt(at, api(withApply(problem(409, "ACCOUNT_CLOSED"))).client);
    await screen.findByRole("alert");
    expect(inBar()).toEqual(["До файлів"]);
  });

  it("DS-14@accounts AC10, SCR-02 «Майстер»: a refused apply — back and retry", async () => {
    renderAt(at, api(withApply(refused([{ path: "batchId", issue: "currency" }]))).client);
    await screen.findByRole("heading", { name: "Імпорт не застосовано" });
    expect(inBar()).toEqual(["Назад до перевірки", "Спробувати ще раз"]);
  });

  it("DS-14@accounts AC10, SCR-02 «Майстер»: new pairs — «Вирішити пари»", async () => {
    renderAt(at, api(withApply(conflict(NEW))).client);
    await screen.findByRole("heading", { name: "З’явилися нові сумнівні пари" });
    expect(inBar()).toEqual(["Вирішити пари"]);
  });

  it("DS-14@accounts AC10, SCR-02 «Майстер»: «Готово» — the status line and its actions", async () => {
    renderAt(at, api().client);
    await resultShown();
    await waitFor(() => expect(inBar().length).toBeGreaterThan(2));
    expect(inBar().slice(0, 2)).toEqual(["Імпортувати ще", "До транзакцій"]);
    expect(inBar()[2]).toMatch(/^Далі: /);
    const status = document.querySelector(".ws-action-bar .ws-wizard-bar-status")!;
    expect(status.textContent).not.toBe("");
  });

  it("DS-14@accounts AC10, SCR-02 «Майстер»: a rolled-back import — no status line, two actions", async () => {
    const rollback = { mode: "keep-changed", rolledBackAt: "2026-11-03T10:00:00Z", reversalsPending: 0 };
    const counts = { rolledBack: 1, kept: 0, transfers: 0, restored: 0 };
    const gone = {
      status: 200,
      body: resultOf("rolled-back", { rollback: { ...rollback, counts, kept: [] } }),
    };
    const { client } = api({ [`GET /v1/import/batches/${BATCH}/result`]: () => gone }, "rolled-back");
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Імпорт скасовано" });
    expect(inBar()).toEqual(["Імпортувати ще", "До транзакцій"]);
    expect(document.querySelector(".ws-action-bar .ws-wizard-bar-status")).toBeNull();
  });
});
