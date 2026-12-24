import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ComponentProps } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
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
import { ReviewStep } from "../import/ReviewStep.tsx";
import { PreviewView } from "./ReparseDialog.tsx";
import { POLLING } from "../import/useImportStep.ts";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * IMP-07@poc FR 8–12, AC3–AC6 (wave 2 rows 50 and 143): «Перечитати іншим шаблоном» on the step «Перевірка розпізнавання»
 * (S-171), on `POST …/files/{fileId}/reparse/preview` and `…/reparse` of #803 and the list `GET /v1/import/recipes`. The
 * numbers of a preview are the server's: the fake answers them and the screen only shows them. Synthetic data only; the
 * rest of the step is tested in `imp08b-review.test.tsx`.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "importTemplates.css"), "utf8");

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const T1 = "00000000-0000-4000-8000-000000000101";
const T2 = "00000000-0000-4000-8000-000000000102";
const T3 = "00000000-0000-4000-8000-000000000103";
const BASE = `/v1/import/batches/${BATCH}/files/${F1}`;

const template = (id: string, name: string, over: Record<string, unknown> = {}) => ({
  id,
  name,
  scope: "space",
  accountId: null,
  fingerprint: "fp",
  schemaVersion: 1,
  stale: false,
  version: 1,
  useCount: 1,
  lastUsedAt: null,
  createdAt: "2026-10-01T09:00:00Z",
  updatedAt: "2026-10-01T09:00:00Z",
  ...over,
});
const TEMPLATES = [
  template(T1, "monobank · картка"),
  template(T2, "ПриватБанк · CSV (старий формат)", { stale: true }),
  template(T3, "Raiffeisen · виписка XLSX"),
];

const side = (row: number, over: Record<string, unknown> = {}) => ({
  row,
  date: "2026-10-05",
  amount: "-38.10",
  currency: "EUR",
  description: `SILPO ${row}`,
  counterparty: null,
  account: null,
  state: "ok",
  ...over,
});
const previewBody = (over: Record<string, unknown> = {}) => ({
  rowsBefore: 120,
  rowsAfter: 121,
  changed: 12,
  added: 3,
  removed: 2,
  decisionsCarried: 3,
  decisionsAtRisk: 1,
  decisionsLost: [{ kind: "row", count: 1, accounts: [] }],
  errorsFixed: 4,
  errorsAfter: 2,
  formatChanged: false,
  recipeFormat: "match",
  more: false,
  changes: [
    { change: "changed", before: side(4), after: side(4, { amount: "-38.50" }) },
    { change: "added", before: null, after: side(130, { state: "needs-review" }) },
    { change: "removed", before: side(9, { state: "excluded" }), after: null },
  ],
  ...over,
});
const doneBody = { ...previewBody(), state: "parsed" };

interface Over {
  preview?: Reply | (() => Reply | Promise<Reply>);
  reparse?: Reply | (() => Reply | Promise<Reply>);
  recipes?: Reply | (() => Reply | Promise<Reply>);
}
/** The server of one file of an open batch, with the templates of the space and the two re-parse routes. */
function api(o: Over = {}) {
  const rows = Array.from({ length: 3 }, (_, i) => i + 1);
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: {
      status: 200,
      body: {
        id: BATCH,
        name: null,
        state: "parsed",
        version: 1,
        createdAt: "2026-11-02T10:00:00Z",
        lastActionAt: "2026-11-02T10:00:00Z",
        applying: false,
        files: { accepted: 1, rejected: 0 },
        fileList: [
          {
            id: F1,
            position: 1,
            fileName: "privat-oct-2026.xls",
            status: "accepted",
            format: "csv",
            sizeBytes: 1000,
            rejectionCode: null,
            createdAt: "2026-11-02T10:00:00Z",
            rejection: null,
          },
        ],
      },
    },
    [`GET /v1/import/batches/${BATCH}/parse`]: {
      status: 200,
      body: {
        batch: { id: BATCH, state: "parsed" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            position: 1,
            state: "parsed",
            refusal: null,
            recipe: null,
            accountId: ACCOUNT,
            engineVersion: "1",
            rowCount: 3,
            checks: { currency: "EUR", flags: [] },
            history: null,
            previousFileId: null,
          },
        ],
      },
    },
    [`GET /v1/import/batches/${BATCH}/readiness`]: {
      status: 200,
      body: { ready: true, refusals: [], codes: [], files: [{ fileId: F1, balance: null, history: null }] },
    },
    // G16: the step «Перевірка» also reads the answers given so far.
    [`GET /v1/import/batches/${BATCH}/decisions`]: { status: 200, body: { decisions: [], nextCursor: null } },
    [`GET ${BASE}/review`]: {
      status: 200,
      body: {
        counts: {
          rows: 3,
          states: { ok: 3, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
          changed: 0,
          signUnconfirmed: 0,
        },
        signGroup: { rows: 0, action: null },
        analysis: {
          table: { headerRow: 1, dataRows: 3, evidence: [] },
          columns: [],
          dates: null,
          numbers: null,
          sign: null,
          currency: { mode: "file", code: "EUR", evidence: [] },
        },
        encoding: null,
        delimiter: null,
      },
    },
    [`GET ${BASE}/review/rows`]: { status: 200, body: { items: [], nextCursor: null } },
    [`GET ${BASE}/rows`]: {
      status: 200,
      body: {
        items: rows.map((n) => ({
          row: n,
          date: "2026-10-05",
          valueDate: null,
          currency: "EUR",
          legs: [{ amount: "-1.00", currency: "EUR" }],
          fee: null,
          balance: null,
          original: null,
          rate: null,
          description: `SILPO ${n}`,
          counterparty: null,
          reference: null,
          currencyMark: null,
          flags: [],
        })),
        nextCursor: null,
      },
    },
    [`GET ${BASE}/duplicates`]: {
      status: 200,
      body: { items: [], nextCursor: null, accountId: ACCOUNT, afterEarlierFile: false },
    },
    [`GET ${BASE}/review/original`]: {
      status: 200,
      body: { page: 1, pages: 1, lines: 3, headerRow: null, columns: 1, width: 1, rows: [] },
    },
    "GET /v1/import/recipes": o.recipes ?? { status: 200, body: { items: TEMPLATES, nextCursor: null } },
    [`POST ${BASE}/reparse/preview`]: o.preview ?? { status: 200, body: previewBody() },
    [`POST ${BASE}/reparse`]: o.reparse ?? { status: 200, body: doneBody },
  });
}

const at = () => `#${importPath(BATCH, "review")}`;
const posts = (calls: Call[], suffix: string) =>
  calls.filter((c) => c.method === "POST" && c.path === `${BASE}/${suffix}`);
const reviewReads = (calls: Call[]) =>
  calls.filter((c) => c.method === "GET" && c.path === `${BASE}/review`).length;

async function openDialog(client: ReturnType<typeof api>["client"]) {
  renderAt(at(), client);
  fireEvent.click(await screen.findByRole("button", { name: "Перечитати іншим шаблоном" }));
  return await screen.findByRole("dialog", { name: "Перечитати файл іншим шаблоном" });
}
const choose = async (dialog: HTMLElement, name: string) => {
  const select = (await within(dialog).findByRole("combobox", { name: "Шаблон" })) as HTMLSelectElement;
  const option = within(select).getByRole("option", { name: (n) => n.startsWith(name) }) as HTMLOptionElement;
  fireEvent.change(select, { target: { value: option.value } });
};
const preview = async (dialog: HTMLElement, name = "monobank · картка") => {
  await choose(dialog, name);
  fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
  await within(dialog).findByText("Змінено: 12");
};
const applyButton = (d: HTMLElement) => within(d).getByRole("button", { name: "Прочитати за шаблоном" });
const isDisabled = (el: HTMLElement) =>
  el.getAttribute("aria-disabled") === "true" || (el as HTMLButtonElement).disabled;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});

describe("IMP-09@poc FR 1 — «Виправити правила» on the step «Перевірка розпізнавання»", () => {
  it("IMP-09@poc FR 1: the step links to the rule editor of the file it shows", async () => {
    renderAt(at(), api().client);
    const link = await screen.findByRole("link", { name: "Виправити правила" });
    // IMP-09@poc FR 1: the address keeps the step the editor was opened from, to return there.
    expect(link.getAttribute("href")).toBe(`#/import/${BATCH}/rules/${F1}?from=review`);
  });
});

describe("IMP-07@poc FR 8 — «Перечитати іншим шаблоном» on the step «Перевірка розпізнавання»", () => {
  it("IMP-07@poc FR 8: the step offers the button; the dialog asks for a template of the space and says the stored original is read again", async () => {
    const dialog = await openDialog(api().client);
    expect(within(dialog).getByText(/Завантажувати файл знову не треба/)).toBeTruthy();
    const select = within(dialog).getByRole("combobox", { name: "Шаблон" });
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Оберіть шаблон",
      "monobank · картка",
      "ПриватБанк · CSV (старий формат) (застарілий)",
      "Raiffeisen · виписка XLSX",
    ]);
    // The preview is not offered before a template is chosen; no re-read can be sent yet.
    expect(isDisabled(within(dialog).getByRole("button", { name: "Переглянути зміни" }))).toBe(true);
    expect(within(dialog).queryByRole("button", { name: "Прочитати за шаблоном" })).toBeNull();
  });

  it("IMP-07@poc FR 5: a template of an old schema («застарілий») is listed but cannot be chosen", async () => {
    const dialog = await openDialog(api().client);
    const stale = within(dialog).getByRole("option", { name: /застарілий/ }) as HTMLOptionElement;
    expect(stale.disabled).toBe(true);
  });

  it("IMP-07@poc FR 8: Escape closes the dialog without a request and focus returns to the button", async () => {
    const { client, calls } = api();
    renderAt(at(), client);
    const opener = await screen.findByRole("button", { name: "Перечитати іншим шаблоном" });
    opener.focus();
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Перечитати файл іншим шаблоном" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Перечитати іншим шаблоном" }));
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
});

describe("IMP-07@poc AC3 — the preview shows the counts and the changes and changes nothing", () => {
  it("IMP-07@poc AC3: the preview of a 120-row file shows the rows before and after, the changed, added and removed counts and the change of each row; only the preview is asked for", async () => {
    const { client, calls } = api();
    const dialog = await openDialog(client);
    await preview(dialog);
    expect(within(dialog).getByText("Рядків у файлі: було 120, стане 121")).toBeTruthy();
    expect(within(dialog).getByText("Змінено: 12")).toBeTruthy();
    expect(within(dialog).getByText("Додано: 3")).toBeTruthy();
    expect(within(dialog).getByText("Видалено: 2")).toBeTruthy();
    const changes = within(dialog).getByRole("list", { name: "Зміни по рядках" }) as HTMLElement;
    const items = within(changes).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(plain(items[0]!.textContent)).toContain("Рядок 4 · Змінено");
    expect(plain(items[0]!.textContent)).toContain("Було: 5 жовт. 2026 р. · −38,10 € · SILPO 4 · Гаразд");
    expect(plain(items[0]!.textContent)).toContain("Стало: 5 жовт. 2026 р. · −38,50 € · SILPO 4 · Гаразд");
    expect(plain(items[1]!.textContent)).toContain("Рядок 130 · Додано");
    expect(items[1]!.textContent).not.toContain("Було");
    expect(plain(items[2]!.textContent)).toContain("Рядок 9 · Видалено");
    expect(items[2]!.textContent).not.toContain("Стало");
    expect(posts(calls, "reparse/preview")).toHaveLength(1);
    expect(posts(calls, "reparse/preview")[0]!.body).toEqual({ recipeId: T1 });
    // «Нічого не змінилось»: no re-read was sent, the stored parse was not touched.
    expect(posts(calls, "reparse")).toHaveLength(0);
  });

  it("IMP-07@poc FR 8: a preview with no changes says that no row would change; one cut at 200 changes says so", async () => {
    const dialog = await openDialog(
      api({
        preview: {
          status: 200,
          body: previewBody({ changed: 0, added: 0, removed: 0, changes: [], more: false }),
        },
      }).client,
    );
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    expect(await within(dialog).findByText("Жоден рядок не зміниться.")).toBeTruthy();
    expect(within(dialog).queryByText("Показано перші 200 змін.")).toBeNull();
  });

  it("IMP-07@poc FR 8: more than 200 changes — the first 200 are shown and the dialog says so", async () => {
    const changes = Array.from({ length: 200 }, (_, i) => ({
      change: "changed",
      before: side(i + 1),
      after: side(i + 1, { amount: "-1.00" }),
    }));
    const dialog = await openDialog(
      api({ preview: { status: 200, body: previewBody({ changes, more: true, changed: 260 }) } }).client,
    );
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    expect(await within(dialog).findByText("Показано перші 200 змін.")).toBeTruthy();
    expect(
      within(within(dialog).getByRole("list", { name: "Зміни по рядках" })).getAllByRole("listitem"),
    ).toHaveLength(200);
  });

  it("IMP-07@poc FR 8: choosing another template drops the preview and both confirmations", async () => {
    const dialog = await openDialog(api().client);
    await preview(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати файл/ }));
    await choose(dialog, "Raiffeisen");
    expect(within(dialog).queryByText("Змінено: 12")).toBeNull();
    expect(within(dialog).queryByRole("checkbox")).toBeNull();
  });

  it("IMP-07@poc FR 8: while the preview is asked for the button says so and cannot be pressed twice", async () => {
    let release: (r: Reply) => void = () => undefined;
    const { client, calls } = api({ preview: () => new Promise<Reply>((r) => (release = r)) });
    const dialog = await openDialog(client);
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    const busy = await within(dialog).findByRole("button", { name: "Дивимось, що зміниться…" });
    expect(isDisabled(busy)).toBe(true);
    fireEvent.click(busy);
    expect(posts(calls, "reparse/preview")).toHaveLength(1);
    release({ status: 200, body: previewBody() });
    expect(await within(dialog).findByText("Змінено: 12")).toBeTruthy();
  });
});

describe("IMP-07@poc FR 10, AC4 — the decisions carried over", () => {
  it("IMP-07@poc FR 8, FR 10: the preview says how many choices are kept and names, by kind and account, the ones to repeat", async () => {
    const lost = [
      { kind: "file-account", count: 1, accounts: [{ name: "Картка …4821", currency: "EUR" }] },
      { kind: "row", count: 2, accounts: [] },
    ];
    const dialog = await openDialog(
      api({ preview: { status: 200, body: previewBody({ decisionsLost: lost }) } }).client,
    );
    await preview(dialog);
    expect(within(dialog).getByText("Ваших виборів збережеться: 3")).toBeTruthy();
    const list = within(dialog).getByRole("list", {
      name: "Доведеться вибрати заново: 1",
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((x) => plain(x.textContent)),
    ).toEqual(["Рахунок, куди записати: Картка …4821 (EUR)", "Що робити з окремими рядками: 2"]);
  });

  it("IMP-07@poc FR 10: the choice of the file's own account is named without a list of names", async () => {
    const lost = [{ kind: "file-account", count: 1, accounts: [] }];
    const dialog = await openDialog(
      api({ preview: { status: 200, body: previewBody({ decisionsLost: lost }) } }).client,
    );
    await preview(dialog);
    expect(within(dialog).getByText("Рахунок, куди записати файл")).toBeTruthy();
  });

  it("IMP-07@poc FR 10: with nothing to choose again the dialog says so", async () => {
    const dialog = await openDialog(
      api({ preview: { status: 200, body: previewBody({ decisionsLost: [], decisionsAtRisk: 0 }) } }).client,
    );
    await preview(dialog);
    expect(within(dialog).getByText("Нічого вибирати заново не доведеться.")).toBeTruthy();
    expect(within(dialog).queryByText(/Доведеться вибрати заново/)).toBeNull();
  });

  it("IMP-07@poc FR 8: the preview counts the rows with an error and says why a changed row was one", async () => {
    const changes = [
      {
        change: "changed",
        before: side(4, { state: "error", amount: null, issue: "amount", issueDetail: null }),
        after: side(4),
      },
    ];
    const dialog = await openDialog(api({ preview: { status: 200, body: previewBody({ changes }) } }).client);
    await preview(dialog);
    expect(within(dialog).getByText("Рядків з помилкою, які тепер прочитаються: 4")).toBeTruthy();
    expect(within(dialog).getByText("Рядків з помилкою залишиться: 2")).toBeTruthy();
    const row = within(within(dialog).getByRole("list", { name: "Зміни по рядках" })).getByRole("listitem");
    expect(row.textContent).toMatch(/Помилка: \S/);
  });

  it("IMP-07@poc FR 8: a changed row says what differs — the account, a lost description, hidden digits", async () => {
    const changes = [
      {
        change: "changed",
        before: side(4, { account: "Картка для покупок" }),
        after: side(4, { account: "SILPO 4", description: null }),
      },
      { change: "changed", before: side(5, { account: "Готівка" }), after: side(5) },
      { change: "changed", before: side(6), after: side(6) },
    ];
    const dialog = await openDialog(api({ preview: { status: 200, body: previewBody({ changes }) } }).client);
    await preview(dialog);
    const rows = within(within(dialog).getByRole("list", { name: "Зміни по рядках" }))
      .getAllByRole("listitem")
      .map((x) => plain(x.textContent));
    expect(rows[0]).toContain("SILPO 4 · Рахунок: Картка для покупок · Гаразд");
    expect(rows[0]).toContain("без опису · Рахунок: SILPO 4 · Гаразд");
    expect(rows[1]).toContain("рахунок не вказано");
    expect(rows[2]).toContain("Відрізняються лише приховані цифри номера");
    expect(rows[0]).not.toContain("приховані цифри");
  });

  it.each([
    ["uk", "Було:", "Стало:"],
    ["en", "Before:", "After:"],
  ] as const)(
    "IMP-07@poc FR 8: in %s, only the fields that differ are marked, on both sides",
    (locale, was, now) => {
      const data = previewBody({
        changes: [
          { change: "changed", before: side(4), after: side(4, { amount: "-38.50" }) },
          { change: "changed", before: side(5), after: side(5) },
          {
            change: "changed",
            before: side(6, { description: "Переказ …1111" }),
            after: side(6, { description: "Переказ …1111" }),
          },
          { change: "added", before: null, after: side(7) },
          { change: "removed", before: side(8), after: null },
        ],
      }) as unknown as ComponentProps<typeof PreviewView>["data"];
      const { container } = render(
        <I18nProvider initialLocale={locale}>
          <PreviewView data={data} />
        </I18nProvider>,
      );
      const rows = [...container.querySelectorAll(".rep-change")];
      const marked = (i: number, tag: "del" | "ins") =>
        [...rows[i]!.querySelectorAll(tag)].map((x) => plain(x.textContent));
      expect(marked(0, "del")).toEqual([expect.stringContaining("38")]);
      expect(marked(0, "ins")).toEqual([expect.stringMatching(/38[.,]50/)]);
      expect([...marked(1, "del"), ...marked(1, "ins")]).toEqual([]);
      expect(marked(2, "del")).toEqual(["Переказ …1111"]);
      expect(marked(2, "ins")).toEqual(["Переказ …1111"]);
      expect([...rows[3]!.querySelectorAll("del, ins"), ...rows[4]!.querySelectorAll("del, ins")]).toEqual(
        [],
      );
      // The line already says which side it is: no hidden word repeats it, and the separators are not marked.
      expect(rows[0]!.textContent).toContain(was);
      expect(rows[0]!.textContent).toContain(now);
      expect(rows[0]!.querySelector(".ws-visually-hidden")).toBeNull();
      expect(container.querySelector("del, ins")!.textContent).not.toContain("·");
    },
  );

  it("IMP-07@poc FR 8: the dialog's own words have no «партія», «рецепт» or «прочитання»", async () => {
    const dialog = await openDialog(
      api({ preview: { status: 200, body: previewBody({ recipeFormat: "unknown" }) } }).client,
    );
    await preview(dialog);
    expect(dialog.textContent).not.toMatch(/парті|рецепт|прочитанн/i);
  });
});

describe("IMP-07@poc AC5 — the confirmation", () => {
  it("IMP-07@poc AC5: «Перечитати» is inactive, with its reason, until the confirmation is ticked, and then sends `confirmed: true`", async () => {
    const { client, calls } = api();
    const dialog = await openDialog(client);
    await preview(dialog);
    const button = applyButton(dialog);
    expect(isDisabled(button)).toBe(true);
    expect(
      within(dialog).getAllByText("Спершу поставте позначку «Так, прочитати файл».").length,
    ).toBeGreaterThan(0);
    fireEvent.click(button);
    expect(posts(calls, "reparse")).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Так, прочитати файл за цим шаблоном" }));
    expect(isDisabled(applyButton(dialog))).toBe(false);
    fireEvent.click(applyButton(dialog));
    await waitFor(() => expect(posts(calls, "reparse")).toHaveLength(1));
    expect(posts(calls, "reparse")[0]!.body).toEqual({
      recipeId: T1,
      confirmed: true,
      formatChangeReviewed: false,
    });
  });

  it("IMP-07@poc AC5: the server's refusal for a missing confirmation (422) is shown in the dialog, which stays open", async () => {
    const dialog = await openDialog(api({ reparse: problem(422, "REPARSE_NOT_CONFIRMED") }).client);
    await preview(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(applyButton(dialog));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Потрібне підтвердження повторного розбору.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("IMP-07@poc FR 9 — a changed format needs a second confirmation", () => {
  const changed = () =>
    api({ preview: { status: 200, body: previewBody({ formatChanged: true, recipeFormat: "changed" }) } });

  it("IMP-07@poc FR 9: a template of another format warns, shows «Я переглянув зміну формату», and «Перечитати» waits for both confirmations", async () => {
    const { client, calls } = changed();
    const dialog = await openDialog(client);
    await preview(dialog);
    expect(
      within(dialog).getByText(/Формат файлу відрізняється від того, з якого створено шаблон/),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    expect(isDisabled(applyButton(dialog))).toBe(true);
    expect(
      within(dialog).getAllByText("Спершу підтвердьте, що переглянули зміну формату.").length,
    ).toBeGreaterThan(0);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Я переглянув зміну формату" }));
    expect(isDisabled(applyButton(dialog))).toBe(false);
    fireEvent.click(applyButton(dialog));
    await waitFor(() => expect(posts(calls, "reparse")).toHaveLength(1));
    expect(posts(calls, "reparse")[0]!.body).toEqual({
      recipeId: T1,
      confirmed: true,
      formatChangeReviewed: true,
    });
  });

  it("IMP-07@poc FR 9: a template of the same format has no second confirmation; an unknown format is named, not blocked", async () => {
    const dialog = await openDialog(api().client);
    await preview(dialog);
    expect(within(dialog).queryByRole("checkbox", { name: "Я переглянув зміну формату" })).toBeNull();
    expect(within(dialog).queryByText(/Формат файлу відрізняється/)).toBeNull();
  });

  it("IMP-07@poc FR 9: a recipe of an unknown format says so", async () => {
    const dialog = await openDialog(
      api({ preview: { status: 200, body: previewBody({ recipeFormat: "unknown" }) } }).client,
    );
    await preview(dialog);
    expect(within(dialog).getByText(/Невідомо, для якого формату файлу/)).toBeTruthy();
    expect(within(dialog).queryByRole("checkbox", { name: "Я переглянув зміну формату" })).toBeNull();
  });
});

describe("IMP-07@poc FR 10 — after the re-read", () => {
  it("IMP-07@poc FR 10: a successful re-read closes the dialog, says what changed and reads the step again", async () => {
    const { client, calls } = api();
    const dialog = await openDialog(client);
    await preview(dialog);
    const before = reviewReads(calls);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(applyButton(dialog));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Файл перечитано: змінено 12, додано 3, видалено 2.")).toBeTruthy();
    await waitFor(() => expect(reviewReads(calls)).toBeGreaterThan(before));
    expect(await screen.findByRole("button", { name: "Перечитати іншим шаблоном" })).toBeTruthy();
  });
});

describe("IMP-07@poc AC6, FR 8 — refusals", () => {
  it("IMP-07@poc AC6: an applied batch is refused «Партію вже застосовано» (409), on the preview and on the re-read", async () => {
    const applied = problem(409, "IMPORT_BATCH_APPLIED");
    const dialog = await openDialog(api({ preview: applied }).client);
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain("Імпорт уже застосовано");
  });

  it("IMP-07@poc AC6: an applied batch refuses the re-read itself «Партію вже застосовано», the dialog stays open and the buttons work again", async () => {
    const dialog = await openDialog(api({ reparse: problem(409, "IMPORT_BATCH_APPLIED") }).client);
    await preview(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(applyButton(dialog));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Імпорт уже застосовано");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    expect(isDisabled(applyButton(dialog))).toBe(false);
    expect(screen.queryByText(/Файл перечитано/)).toBeNull();
  });

  it("IMP-07@poc FR 8, #803: a space at the hour's ceiling (429) — the preview says so with the wait the server named", async () => {
    const dialog = await openDialog(
      api({ preview: problem(429, "RATE_LIMITED", { "retry-after": "42" }) }).client,
    );
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    const alert = await within(dialog).findByRole("alert");
    expect(plain(alert.textContent)).toContain("Забагато повторних розборів. Спробуйте за 42 с.");
    expect(within(dialog).queryByText("Змінено: 12")).toBeNull();
    // Nothing was shown as read: the button to preview is there to try again.
    expect(isDisabled(within(dialog).getByRole("button", { name: "Переглянути зміни" }))).toBe(false);
  });

  it("IMP-07@poc FR 8, #803: 429 on the re-read without a wait says «трохи згодом» and keeps the confirmations", async () => {
    const dialog = await openDialog(api({ reparse: problem(429, "RATE_LIMITED") }).client);
    await preview(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(applyButton(dialog));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Забагато повторних розборів. Спробуйте трохи згодом.",
    );
    expect(
      (within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.queryByText(/Файл перечитано/)).toBeNull();
  });

  it("IMP-07@poc FR 10: a file read again in the meantime (409 BATCH_STATE_CONFLICT) asks to look again", async () => {
    const dialog = await openDialog(api({ reparse: problem(409, "BATCH_STATE_CONFLICT") }).client);
    await preview(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(applyButton(dialog));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Файл уже перечитали в іншому вікні",
    );
  });

  it("IMP-07@poc FR 8: an original that cannot be read with the template (422) and a template that went stale (409) have their own words", async () => {
    const dialog = await openDialog(api({ preview: problem(422, "IMPORT_REPARSE_REFUSED") }).client);
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Оригінал не вдалося прочитати цим шаблоном.",
    );
  });

  it("IMP-07@poc FR 5: a template that went stale after the list was read (409 TEMPLATE_STALE) says to save it again from the editor", async () => {
    const dialog = await openDialog(api({ preview: problem(409, "TEMPLATE_STALE") }).client);
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Шаблон застарілий: збережіть його знову з редактора.",
    );
  });

  it("IMP-07@poc FR 8: no connection on the preview and any other error each have a message with the code, never a lasting wait", async () => {
    const dialog = await openDialog(api({ preview: "network" }).client);
    await choose(dialog, "monobank");
    fireEvent.click(within(dialog).getByRole("button", { name: "Переглянути зміни" }));
    expect((await within(dialog).findByRole("alert")).textContent).toContain(
      "Немає зв'язку. Спробуйте ще раз.",
    );
    expect(isDisabled(within(dialog).getByRole("button", { name: "Переглянути зміни" }))).toBe(false);
  });

  it("IMP-07@poc FR 8: an unexpected error (500) on the re-read says it could not be re-read, with the code", async () => {
    const dialog = await openDialog(api({ reparse: problem(500, "INTERNAL") }).client);
    await preview(dialog);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(applyButton(dialog));
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain("Не вдалося перечитати файл. Спробуйте ще раз.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
  });
});

describe("IMP-07@poc FR 8 — the states of the template list in the dialog", () => {
  it("IMP-07@poc FR 8: loading — a skeleton while the templates are read", async () => {
    renderAt(at(), api({ recipes: () => new Promise<Reply>(() => undefined) }).client);
    fireEvent.click(await screen.findByRole("button", { name: "Перечитати іншим шаблоном" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.querySelector(".ws-skeleton, [data-skeleton]")).toBeTruthy();
    expect(within(dialog).queryByRole("combobox")).toBeNull();
  });

  it("IMP-07@poc FR 8: empty — «Шаблонів ще немає» and no preview to ask for", async () => {
    const dialog = await openDialog(
      api({ recipes: { status: 200, body: { items: [], nextCursor: null } } }).client,
    );
    expect(await within(dialog).findByText("Шаблонів ще немає")).toBeTruthy();
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    expect(isDisabled(within(dialog).getByRole("button", { name: "Переглянути зміни" }))).toBe(true);
  });

  it("IMP-07@poc FR 8: error and 429 on the list — the message, «Спробувати ще раз» reads the list again", async () => {
    let fail = true;
    const { client, calls } = api({
      recipes: () =>
        fail
          ? problem(429, "RATE_LIMITED", { "retry-after": "5" })
          : { status: 200, body: { items: TEMPLATES, nextCursor: null } },
    });
    renderAt(at(), client);
    fireEvent.click(await screen.findByRole("button", { name: "Перечитати іншим шаблоном" }));
    const dialog = await screen.findByRole("dialog");
    const alert = await within(dialog).findByRole("alert");
    expect(plain(alert.textContent)).toContain("Забагато повторних розборів. Спробуйте за 5 с.");
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(await within(dialog).findByRole("combobox", { name: "Шаблон" })).toBeTruthy();
    expect(calls.filter((c) => c.path === "/v1/import/recipes")).toHaveLength(2);
  });
});

describe("IMP-07@poc FR 8 — accessibility, i18n, layout", () => {
  it("IMP-07@poc FR 8: the dialog is named, its checkboxes have names and a 44 px target, and the reason of an inactive button is written beside it", async () => {
    const dialog = await openDialog(api().client);
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    await preview(dialog);
    for (const box of within(dialog).getAllByRole("checkbox"))
      expect(box.closest("label")?.textContent).toMatch(/\S/);
    expect(css).toMatch(/\.rep-check[^{]*\{[^}]*min-block-size: var\(--ws-touch-target\)/s);
    expect(dialog.textContent).toContain("Спершу поставте позначку «Так, прочитати файл».");
  });

  it("IMP-07@poc FR 8: the dialog reads in English too: the title, the summary, the confirmations", async () => {
    const { client } = api({ preview: { status: 200, body: previewBody({ formatChanged: true }) } });
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ReviewStep batchId={BATCH} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Re-read with another template" }));
    const dialog = await screen.findByRole("dialog", { name: "Re-read the file with another template" });
    const select = await within(dialog).findByRole("combobox", { name: "Template" });
    fireEvent.change(select, { target: { value: T1 } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Preview the changes" }));
    expect(await within(dialog).findByText("Changed: 12")).toBeTruthy();
    expect(within(dialog).getByText("Rows in the file: 120 before, 121 after")).toBeTruthy();
    expect(
      within(dialog).getByRole("checkbox", { name: "Yes, read the file with this template" }),
    ).toBeTruthy();
    expect(within(dialog).getByRole("checkbox", { name: "I have reviewed the format change" })).toBeTruthy();
  });

  it("IMP-07@poc FR 8: a 60-character name and one long word wrap in the list of changes; no sideways scroll and tokens only", () => {
    expect(css).toMatch(/\.rep-change[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).toMatch(/\.rep[^{]*\{[^}]*min-width: 0/s);
    expect(css).not.toMatch(/overflow-x:\s*(scroll|auto)/);
  });
});
