import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { ImportWizardPage } from "../pages/ImportWizardPage.tsx";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { rulesPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import {
  COLUMN_ROLES,
  columnOfPath,
  countValidDates,
  countValidNumbers,
  decodeBytes,
  detectDelimiter,
  markFooter,
  parseDelimited,
  withRole,
} from "./recipeModel.ts";
import { uk } from "../../../../packages/i18n/src/messages/uk.ts";

/**
 * IMP-09@poc (wave 2, row 141): the rule editor (S-172) on the server's raw-table window (#878), the live preview (#882),
 * the whole-file check and the re-read with a `recipe` body (IMP-07) and «Зберегти як шаблон». Synthetic data only; the
 * numbers of a check are the server's. AC5 (the e2e of the automatic match) is a follow-up of the e2e suite.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const TPL = "00000000-0000-4000-8000-000000000101";
const BASE = `/v1/import/batches/${BATCH}/files/${F1}`;

const cell = (r: number, c: number) =>
  r === 1
    ? ["Дата", "Опис", "Сума", "Залишок", "Валюта"][c]!
    : [`${String(r).padStart(2, "0")}.10.2026`, `SILPO ${r}`, `-${r},50`, `${5000 - r},00`, "UAH"][c]!;
const tableBody = (over: Record<string, unknown> = {}) => ({
  columns: 5,
  width: 5,
  from: 1,
  sheet: "Виписка",
  sheets: ["Виписка", "Архів"],
  totalRows: 312,
  rows: Array.from({ length: 50 }, (_, i) => ({
    row: i + 1,
    cells: [0, 1, 2, 3, 4].map((c) => cell(i + 1, c)),
  })),
  ...over,
});
const windowAt = (_c: Call, url: URL): Reply => {
  const from = Number(url.searchParams.get("from") ?? "1");
  return {
    status: 200,
    body: tableBody({ from, rows: tableBody().rows.map((r) => ({ ...r, row: r.row + from - 1 })) }),
  };
};
const liveRow = (row: number, over: Record<string, unknown> = {}) => ({
  row,
  state: "ok",
  date: "2026-10-05",
  amount: "-38.10",
  currency: "UAH",
  description: `SILPO ${row}`,
  counterparty: null,
  ...over,
});
const liveBody = (over: Record<string, unknown> = {}) => ({
  from: 1,
  more: false,
  rowCount: 186,
  rows: [liveRow(2), liveRow(3, { state: "needs-review" })],
  states: { ok: 185, "needs-review": 1, "needs-clarification": 0, error: 0, excluded: 0 },
  columns: [],
  unread: { count: 0, examples: [] },
  ...over,
});
const side = (row: number) => ({
  row,
  date: "2026-10-05",
  amount: "-38.10",
  currency: "UAH",
  description: `SILPO ${row}`,
  counterparty: null,
  account: null,
  state: "ok",
});
const checkBody = (over: Record<string, unknown> = {}) => ({
  rowsBefore: 186,
  rowsAfter: 187,
  changed: 12,
  added: 3,
  removed: 2,
  decisionsCarried: 3,
  decisionsAtRisk: 4,
  decisionsLost: [{ kind: "row", count: 4, accounts: [] }],
  errorsFixed: 0,
  errorsAfter: 0,
  formatChanged: false,
  recipeFormat: "match",
  more: false,
  changes: [{ change: "changed", before: side(4), after: { ...side(4), amount: "-38.50" } }],
  ...over,
});

type Handler = Reply | ((call: Call, url: URL) => Reply);
interface Over {
  format?: string;
  recipeFormat?: "match" | "changed";
  table?: Handler;
  rows?: Handler;
  check?: Handler;
  reparse?: Handler;
  save?: Handler;
  link?: Handler;
  /** The file's format in the parse view (IMP-09 FR 8, AC5); absent — the field is left out (an older server). */
  fileFormat?: Record<string, unknown> | null;
  /** The reading of a file the new engine read (ENG-06@engine FR 8); absent — read the old way. */
  engine?: Record<string, unknown>;
}
function api(o: Over = {}) {
  const recipeId = o.recipeFormat ? TPL : null;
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
            fileName: "export-synthetic.xlsx",
            status: "accepted",
            format: o.format ?? "xlsx",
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
            recipe: recipeId ? { id: recipeId, format: o.recipeFormat } : null,
            ...(o.fileFormat !== undefined ? { format: o.fileFormat } : {}),
            accountId: ACCOUNT,
            engineVersion: "1",
            rowCount: 186,
            checks: o.engine ? { engine: { open: [] } } : null,
            history: null,
            previousFileId: null,
          },
        ],
      },
    },
    [`GET /v1/import/recipes/${TPL}`]: {
      status: 200,
      body: {
        id: TPL,
        name: "Шаблон",
        accountId: null,
        accountValueLast4: null,
        fingerprint: "fp",
        createdAt: "2026-10-01T09:00:00Z",
        lastUsedAt: null,
        recipe: {
          schemaVersion: 1,
          columns: [
            { column: 1, role: "date" },
            { column: 4, role: "balance" },
          ],
        },
      },
    },
    [`GET ${BASE}/reading`]: { status: 200, body: { reading: o.engine ?? null } },
    [`GET ${BASE}/review/table`]: o.table ?? windowAt,
    [`POST ${BASE}/reparse/rows`]: o.rows ?? { status: 200, body: liveBody() },
    [`POST ${BASE}/reparse/preview`]: o.check ?? { status: 200, body: checkBody() },
    [`POST ${BASE}/reparse`]: o.reparse ?? { status: 200, body: { ...checkBody(), state: "parsed" } },
    "POST /v1/import/recipes": o.save ?? { status: 201, body: { id: TPL, name: "x" } },
    [`POST ${BASE}/link`]: o.link ?? {
      status: 200,
      body: { token: "tok", expiresAt: "2026-12-01T10:00:00Z" },
    },
  });
}

const bodyOf = (c: Call) => c.body as { recipe: Record<string, unknown> } & Record<string, unknown>;
const posts = (calls: Call[], suffix: string) =>
  calls.filter((c) => c.method === "POST" && c.path === `${BASE}/${suffix}`);
async function open(client: ReturnType<typeof api>["client"], template?: string) {
  renderAt(`#${rulesPath(BATCH, F1, template)}`, client);
  return await screen.findByRole("heading", { level: 1, name: "Правила розбору" });
}
// The role list of a column is the shared select «з пошуком» (CMP-03): a button that opens a panel.
const roleLabel = (value: string) =>
  value === "" ? "Оберіть роль" : uk[`importRules.role.${value}` as keyof typeof uk];
const role = (column: string) => screen.getByRole("button", { name: new RegExp(`^Роль колонки ${column} `) });
const shownRole = (column: string) => role(column).querySelector(".ws-select-value")!.textContent;
const roleValue = (column: string) =>
  ["", ...COLUMN_ROLES].find((value) => roleLabel(value) === shownRole(column));
function roleOptions(column: string) {
  fireEvent.click(role(column));
  const list = screen.getByRole("listbox", { name: `Роль колонки ${column}` });
  const labels = within(list)
    .getAllByRole("option")
    .map((o) => o.textContent);
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Пошук" }), { key: "Escape" });
  return labels;
}
function pick(column: string, value: string) {
  fireEvent.click(role(column));
  const list = screen.getByRole("listbox", { name: `Роль колонки ${column}` });
  fireEvent.click(within(list).getByRole("option", { name: roleLabel(value) }));
}
const lastRows = (calls: Call[]) => bodyOf(posts(calls, "reparse/rows").at(-1)!).recipe;
const isOff = (el: HTMLElement) =>
  el.getAttribute("aria-disabled") === "true" || (el as HTMLButtonElement).disabled;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(() => vi.restoreAllMocks());

describe("CMP-03@poc: the role of a column is the shared select", () => {
  it("CMP-03@poc AC4: the long list of roles is the «з пошуком» variant, never the native one", async () => {
    await open(api().client);
    await screen.findByText("Показано рядків: 50 із 312");
    const button = screen.getByRole("button", { name: /^Роль колонки A / });
    expect(button.className).toContain("ws-select-trigger");
    expect(document.querySelector(".imr-grid select")).toBeNull();
  });
});

describe("IMP-09@poc FR 1 — the entry from the review step", () => {
  it("IMP-09@poc FR 1: «Виправити правила» of the step «Перевірка розпізнавання» opens the editor of that file", () => {
    expect(rulesPath(BATCH, F1)).toBe(`/import/${BATCH}/rules/${F1}`);
    expect(rulesPath(BATCH, F1, TPL)).toBe(`/import/${BATCH}/rules/${F1}/${TPL}`);
  });
});

describe("IMP-09@poc FR 2, FR 12, AC9 — the raw table as a grid", () => {
  it("IMP-09@poc FR 2: an XLSX window comes from the server (one sheet, 50 rows), with the sheet choice and the buttons for the next and previous rows", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByRole("table", { name: "" }).catch(() => undefined);
    await screen.findByText("Показано рядків: 50 із 312");
    const get = calls.find((c) => c.method === "GET" && c.path === `${BASE}/review/table`)!;
    expect(get).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Наступні рядки" }));
    await waitFor(() => expect(calls.filter((c) => c.path === `${BASE}/review/table`).length).toBe(2));
    expect(isOff(screen.getByRole("button", { name: "Попередні рядки" }))).toBe(false);
  });

  it("IMP-09@poc AC9: an XLSX of two sheets is a grid with column letters, row numbers, the header row, the sheet choice, the caption «показано 50 з 312 рядків», a role list above each column and the result under the settings", async () => {
    const { client } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    const grid = screen.getByRole("region", { name: "Таблиця файлу" });
    for (const letter of ["A", "B", "C", "D", "E"])
      expect(within(grid).getByRole("columnheader", { name: letter })).toBeTruthy();
    expect(within(grid).getByRole("radio", { name: "Позначити рядок 7" })).toBeTruthy();
    const sheet = screen.getByRole("combobox", { name: "Аркуш" });
    expect(
      within(sheet)
        .getAllByRole("option")
        .map((x) => x.textContent),
    ).toEqual(["Оберіть…", "Виписка", "Архів"]);
    for (const c of ["A", "B", "C", "D", "E"]) expect(role(c)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Результат · попередній перегляд" })).toBeTruthy();
    // The settings are above the result, the grid above the settings.
    const order = [
      grid,
      screen.getByRole("group", { name: "Дати й числа" }),
      screen.getByRole("heading", { name: /Результат/ }),
    ];
    expect(order[0]!.compareDocumentPosition(order[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(order[1]!.compareDocumentPosition(order[2]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("IMP-09@poc FR 12 / AC10: a CSV is parsed in the browser into the same grid, never shown as raw text; a change of a role updates the result", async () => {
    const csv = "Дата;Опис;Сума\n31.10.2026;АТБ 112;-18,35\n30.10.2026;WOG 1123;-54,20\n";
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new TextEncoder().encode(csv)));
    const { client, calls } = api({ format: "csv" });
    await open(client);
    const grid = await screen.findByRole("region", { name: "Таблиця файлу" });
    await within(grid).findByText("АТБ 112");
    expect(within(grid).getByRole("columnheader", { name: "C" })).toBeTruthy();
    expect(screen.queryByText(/Дата;Опис;Сума/)).toBeNull();
    pick("C", "amount");
    await waitFor(() => expect(lastRows(calls).columns).toEqual([{ column: 3, role: "amount" }]));
    await screen.findByText("Розпізнано рядків: 186");
  });

  it("IMP-09@poc EC1: a text file has no server window — the table comes from the original in the browser", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(new TextEncoder().encode("a,b\n1,2\n")));
    const { client, calls } = api({ format: "csv" });
    await open(client);
    await screen.findByText("Показано рядків: 2 із 2");
    expect(calls.some((c) => c.path === `${BASE}/review/table`)).toBe(false);
    expect(calls.some((c) => c.path === `${BASE}/link`)).toBe(true);
  });

  it("IMP-09@poc EC2: an unknown sheet (404) says «Частину таблиці не знайдено»", async () => {
    const { client } = api({ table: problem(404, "NOT_FOUND") });
    await open(client);
    expect(await screen.findByText("Частину таблиці не знайдено")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
  });
});

describe("IMP-09@poc FR 3, FR 4, AC1, AC2 — roles and marked rows", () => {
  it("IMP-09@poc FR 3: each column has a role list of the roles (IMP-15 G2: with «Рахунок»; IMP-09@main-flows FR 2: also the person's own ones; FR 3: and the bank statement's); an ignored column is grey and still says «Ігнорувати» (BUD-11@poc EC4)", async () => {
    const { client } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    const labels = roleOptions("A");
    expect(labels).toEqual([
      "Оберіть роль",
      "Дата",
      "Дата валютування",
      "Сума",
      "Списання",
      "Зарахування",
      "Залишок",
      "Валюта",
      "Опис",
      "Отримувач / платник",
      "Референс",
      "Статус",
      "Комісія",
      "Оригінальна сума",
      "Оригінальна валюта",
      "Курс обміну",
      "Категорія банку",
      "MCC",
      "Рахунок",
      "Категорія",
      "Підкатегорія",
      "Позначка переказу",
      "Нотатка",
      "Теги",
      "Ігнорувати",
    ]);
    pick("E", "ignore");
    expect(roleValue("E")).toBe("ignore");
    expect(role("E").closest("td")!.hasAttribute("data-ignored")).toBe(true);
    expect(role("A").closest("td")!.hasAttribute("data-ignored")).toBe(false);
  });

  it("IMP-09@poc AC1: a column read as the balance gets the role «Сума» and the live preview at once asks for and shows the right sums", async () => {
    const { client, calls } = api({
      rows: (c) => {
        const cols = (bodyOf(c).recipe.columns ?? []) as { column: number; role: string }[];
        const amountIsC = cols.some((x) => x.column === 3 && x.role === "amount");
        return {
          status: 200,
          body: liveBody({ rows: [liveRow(2, { amount: amountIsC ? "-18.35" : "5140.00" })] }),
        };
      },
    });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("D", "amount");
    await screen.findByText(/5\s?140,00/);
    pick("D", "balance");
    pick("C", "amount");
    await waitFor(() => expect(screen.getByText(/18,35/)).toBeTruthy());
    expect(lastRows(calls).columns).toEqual([
      { column: 3, role: "amount" },
      { column: 4, role: "balance" },
    ]);
  });

  it("IMP-09@poc FR 4: a row is marked as the header, the start of the table or a totals row", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    const mark = screen.getByRole("group", { name: "Позначити рядок" });
    expect(isOff(within(mark).getByRole("button", { name: "Це заголовок" }))).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Позначити рядок 3" }));
    fireEvent.click(within(mark).getByRole("button", { name: "Тут починається таблиця" }));
    await waitFor(() => expect(lastRows(calls).file).toEqual({ skipRows: 2, headerRow: null }));
    fireEvent.click(within(mark).getByRole("button", { name: "Це рядок підсумку" }));
    await waitFor(() => expect(lastRows(calls).file).toMatchObject({ footerRows: 310 }));
    expect(markFooter({ schemaVersion: 1 }, 312, 312).file).toEqual({ footerRows: 1 });
  });

  it("IMP-09@poc AC2: marking row 7 as the header sets the header row, and the rows above it are skipped", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    fireEvent.click(screen.getByRole("radio", { name: "Позначити рядок 7" }));
    fireEvent.click(screen.getByRole("button", { name: "Це заголовок" }));
    await waitFor(() => expect(lastRows(calls).file).toEqual({ headerRow: 7 }));
    expect(screen.getByText(/рядок 7 — заголовки, пропускається/)).toBeTruthy();
    expect(screen.getByRole("row", { name: /^(Позначити рядок )?7 / }).hasAttribute("data-header")).toBe(
      true,
    );
  });
});

describe("IMP-09@poc FR 2 — the file's own name over each column", () => {
  const namedBy = (names: string[]) =>
    names.map((header, i) => ({ column: i + 1, header, role: "ignore", part: null }));
  const rowsByHeader = (call: Call): Reply => ({
    status: 200,
    body: liveBody({
      columns: namedBy(
        bodyOf(call).recipe.file && (bodyOf(call).recipe.file as { headerRow?: number }).headerRow === 7
          ? ["07.10.2026", "SILPO 7", "-7,50", "4993,00", "UAH"]
          : ["Дата", "Опис", "Сума", "Залишок", "Валюта"],
      ),
    }),
  });
  // The header cell of a column by its letter; the role list is in the row below.
  const head = (letter: string) =>
    [...document.querySelectorAll<HTMLElement>(".imr-grid thead th")].find(
      (th) => th.querySelector(".imr-col-letter")?.textContent === letter,
    )!;

  it("IMP-09@poc FR 2: the names stay over the columns on the next rows of the file", async () => {
    const { client } = api({ rows: rowsByHeader });
    await open(client);
    await waitFor(() => expect(head("C").textContent).toContain("Сума"));
    fireEvent.click(screen.getByRole("button", { name: "Наступні рядки" }));
    await screen.findByRole("radio", { name: "Позначити рядок 51" });
    expect(head("C").textContent).toContain("Сума");
    expect(head("E").textContent).toContain("Валюта");
  }, 20_000);

  it("IMP-09@poc FR 2: another row marked as the header renames the columns", async () => {
    const { client } = api({ rows: rowsByHeader });
    await open(client);
    await waitFor(() => expect(head("B").textContent).toContain("Опис"));
    fireEvent.click(screen.getByRole("radio", { name: "Позначити рядок 7" }));
    fireEvent.click(screen.getByRole("button", { name: "Це заголовок" }));
    await waitFor(() => expect(head("B").textContent).toContain("SILPO 7"));
    expect(head("B").textContent).not.toContain("Опис");
  }, 20_000);
});

describe("IMP-09@poc FR 5, AC3 — the panels", () => {
  it("IMP-09@poc FR 5: the panels «Файл», «Дати й числа» and «Знак» change the recipe", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("A", "date");
    pick("C", "amount");
    for (const name of ["Файл", "Дати й числа", "Знак"])
      expect(screen.getByRole("group", { name })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Знак суми" }), { target: { value: "indicator" } });
    fireEvent.change(screen.getByRole("textbox", { name: /Значення «вихід»/ }), {
      target: { value: "Дебет, Списання" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Рядок заголовка" }), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("radio", { name: /крапка.*1,234\.56/ }));
    await waitFor(() => {
      const r = lastRows(calls);
      expect(r.sign).toMatchObject({ mode: "indicator", outValues: ["Дебет", "Списання"] });
      expect(r.file).toMatchObject({ headerRow: 2 });
      expect(r.numbers).toMatchObject({ decimalSeparator: "." });
    });
    expect(screen.getByRole("combobox", { name: "Колонка-позначка" })).toBeTruthy();
  }, 20_000);

  it("IMP-09@poc AC3: the date formats «день-місяць» and «місяць-день» each show how many values of the column are valid", async () => {
    const rows = ["13.01.2026", "05.02.2026", "25.03.2026", "11.12.2026"];
    expect(countValidDates(rows, "dmy")).toBe(4);
    expect(countValidDates(rows, "mdy")).toBe(2);
    expect(countValidNumbers(["1 234,56", "-18,35", "1,234.56"], ",", " ")).toBe(2);
    const { client } = api({
      table: {
        status: 200,
        body: tableBody({
          rows: [{ row: 1, cells: ["Дата"] }, ...rows.map((d, i) => ({ row: i + 2, cells: [d] }))],
          columns: 1,
          width: 1,
        }),
      },
    });
    await open(client);
    await screen.findByText(/Показано рядків: 5 із 312/);
    pick("A", "date");
    fireEvent.change(screen.getByRole("textbox", { name: "Рядок заголовка" }), { target: { value: "1" } });
    expect(
      await screen.findByRole("radio", { name: /день-місяць-рік\s·\sПравильні\sрядки:\s4\sз\s4/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /місяць-день-рік\s·\sПравильні\sрядки:\s2\sз\s4/ }),
    ).toBeTruthy();
  });
});

describe("IMP-09@poc FR 6, FR 10 — the live preview and the errors", () => {
  it("IMP-09@poc FR 6: with roles given by the system only, the empty preview does not say there are no roles", async () => {
    const { client } = api({ rows: { status: 200, body: liveBody({ columns: READ }) } });
    await open(client);
    expect(await screen.findByText("Ролі визначила система")).toBeTruthy();
    expect(
      screen.getByText("Щоб побачити тут результат, оберіть роль хоча б однієї колонки в таблиці вище."),
    ).toBeTruthy();
    expect(screen.queryByText("Ролей колонок ще немає")).toBeNull();
  });

  it("IMP-09@poc FR 6: every change of a rule shows how the rows are read — state, date, amount, currency and description", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    expect(screen.getByText("Ролей колонок ще немає")).toBeTruthy();
    pick("A", "date");
    const table = await screen.findByRole("region", { name: "Результат за рядками" });
    for (const h of ["Рядок", "Стан", "Дата", "Сума", "Валюта", "Опис"])
      expect(within(table).getByRole("columnheader", { name: h })).toBeTruthy();
    expect(within(table).getByText("Гаразд")).toBeTruthy();
    expect(within(table).getByText("Перегляд")).toBeTruthy();
    expect(screen.getByText("Розпізнано рядків: 186")).toBeTruthy();
    const before = posts(calls, "reparse/rows").length;
    pick("B", "description");
    await waitFor(() => expect(posts(calls, "reparse/rows").length).toBeGreaterThan(before));
  });

  it("IMP-09@poc FR 6 states: loading is a skeleton, an error has «Спробувати ще раз», the grid's loading and empty states have their own texts", async () => {
    let release: (r: Reply) => void = () => undefined;
    const slow = new Promise<Reply>((r) => (release = r));
    const loading = api({ table: () => slow as unknown as Reply });
    const { unmount } = render(<span />);
    unmount();
    renderAt(`#${rulesPath(BATCH, F1)}`, loading.client);
    expect(await screen.findByRole("status", { name: "Завантажуємо таблицю файлу…" })).toBeTruthy();
    release({ status: 200, body: tableBody({ rows: [], totalRows: 0 }) });
    expect(await screen.findByText("У файлі немає рядків")).toBeTruthy();
  });

  it("IMP-09@poc FR 6 error: a failed live preview shows the error state with a retry", async () => {
    let n = 0;
    const { client } = api({
      rows: () => (++n === 1 ? problem(500, "INTERNAL") : { status: 200, body: liveBody() }),
    });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("A", "date");
    expect(await screen.findByText("Не вдалося показати результат.")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Спробувати ще раз" }).at(-1)!);
    expect(await screen.findByText("Розпізнано рядків: 186")).toBeTruthy();
  });

  it("IMP-09@poc FR 10: a refused recipe shows localized texts by code, the field is marked and the path is named", async () => {
    const { client } = api({
      rows: {
        status: 422,
        body: {
          type: "about:blank",
          title: "x",
          status: 422,
          code: "RECIPE_INVALID",
          recipeErrors: [
            { code: "INVALID_VALUE", path: "file.skipRows" },
            { code: "DUPLICATE_COLUMN_RULE", path: "columns[0].column" },
          ],
        },
      },
    });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("A", "date");
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText(/Таке значення не підходить\. Виберіть інше\. Поле: file\.skipRows\./),
    ).toBeTruthy();
    expect(within(alert).getByText(/Для колонки вже є роль\./)).toBeTruthy();
    expect(role("A").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("textbox", { name: /Пропустити рядків/ }).getAttribute("aria-invalid")).toBe(
      "true",
    );
    expect(
      columnOfPath({ schemaVersion: 1, columns: [{ column: 4, role: "date" }] }, "columns[0].role"),
    ).toBe(4);
  });
});

describe("IMP-09@poc FR 7, AC4, EC3 — the check on the whole file", () => {
  const ready = async (o: Over = {}) => {
    const a = api(o);
    await open(a.client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    return a;
  };
  it("IMP-09@poc AC4: «Перевірити на всьому файлі» shows the counts and the changes by row, and the batch is not changed until the confirmation", async () => {
    const { calls } = await ready();
    fireEvent.click(screen.getByRole("button", { name: "Перевірити на всьому файлі" }));
    const dialog = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
    await within(dialog).findByText("Змінено: 12");
    expect(within(dialog).getByText("Додано: 3")).toBeTruthy();
    expect(within(dialog).getByText("Видалено: 2")).toBeTruthy();
    expect(within(dialog).getByRole("list", { name: "Зміни по рядках" })).toBeTruthy();
    expect(bodyOf(posts(calls, "reparse/preview")[0]!).recipe.columns).toEqual([
      { column: 3, role: "amount" },
    ]);
    const apply = within(dialog).getByRole("button", { name: "Прочитати за новими правилами" });
    expect(isOff(apply)).toBe(true);
    expect(posts(calls, "reparse")).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    expect(isOff(apply)).toBe(false);
    fireEvent.click(apply);
    await waitFor(() => expect(posts(calls, "reparse")).toHaveLength(1));
    expect(posts(calls, "reparse")[0]!.body).toMatchObject({
      confirmed: true,
      recipe: { columns: [{ column: 3, role: "amount" }] },
    });
  });

  it("IMP-09@poc EC3: a change of rows with decisions says how many are to be chosen again", async () => {
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Перевірити на всьому файлі" }));
    const dialog = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
    await within(dialog).findByText("Доведеться вибрати заново: 4");
  });

  it("IMP-09@poc FR 7 states: the check is loading, then fails with a retry, and Esc closes it without applying", async () => {
    let n = 0;
    const { calls } = await ready({
      check: () => (++n === 1 ? problem(500, "INTERNAL") : { status: 200, body: checkBody() }),
    });
    fireEvent.click(screen.getByRole("button", { name: "Перевірити на всьому файлі" }));
    const dialog = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
    await within(dialog).findByText(/Не вдалося перечитати файл/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Спробувати ще раз" }));
    await within(dialog).findByText("Змінено: 12");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Перевірка на всьому файлі" })).toBeNull(),
    );
    expect(posts(calls, "reparse")).toHaveLength(0);
  });
});

describe("IMP-09@poc FR 8, AC7, AC8 — «Зберегти як шаблон»: name, scopes, save", () => {
  it("IMP-09@poc AC8: the Owner sees both scopes, «рахунок» and «простір»", async () => {
    const { client } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    fireEvent.click(screen.getByRole("button", { name: "Зберегти як шаблон" }));
    const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    expect(within(dialog).getByRole("radio", { name: "Рахунок" })).toBeTruthy();
    expect(within(dialog).getByRole("radio", { name: "Простір" })).toBeTruthy();
  });

  it("IMP-09@poc FR 8, guide 6.2: the switch «Рахунок / Простір» has a visible label", async () => {
    const { client } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    fireEvent.click(screen.getByRole("button", { name: "Зберегти як шаблон" }));
    const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    const label = within(dialog).getByText("Область шаблону");
    expect(label.classList.contains("ws-visually-hidden")).toBe(false);
  });

  it("IMP-09@poc AC7: a role is assigned and the template saved with the keyboard alone; Esc returns the focus to the button", async () => {
    const user = userEvent.setup();
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    // the role list: focused, opened, searched and chosen by the keys alone
    role("C").focus();
    expect(document.activeElement).toBe(role("C"));
    await user.keyboard("{ArrowDown}");
    await user.keyboard("Сума{ArrowDown}{Enter}");
    expect(roleValue("C")).toBe("amount");
    expect(document.activeElement).toBe(role("C"));
    // the opener is reached by Tab alone and opened by Enter
    const opener = screen.getByRole("button", { name: "Зберегти як шаблон" });
    for (let i = 0; i < 400 && document.activeElement !== opener; i++) await user.tab();
    expect(document.activeElement).toBe(opener);
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    // Esc closes it and the focus is back on the opener
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(opener);
    // open again, fill the name by typing, choose the scope with the keys, save with Enter on the button
    await user.keyboard("{Enter}");
    const again = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    await user.click(within(again).getByRole("textbox", { name: /Назва шаблону/ }));
    await user.keyboard("Виписка · синтетична");
    const account = within(again).getByRole("radio", { name: "Рахунок" });
    account.focus();
    await user.keyboard(" ");
    expect((account as HTMLInputElement).checked).toBe(true);
    const saveButton = within(again).getByRole("button", { name: "Зберегти" });
    for (let i = 0; i < 10 && document.activeElement !== saveButton; i++) await user.tab();
    expect(document.activeElement).toBe(saveButton);
    await user.keyboard("{Enter}");
    await screen.findByText("Шаблон «Виписка · синтетична» збережено.");
    const save = calls.find((c) => c.method === "POST" && c.path === "/v1/import/recipes")!;
    expect(save.body).toMatchObject({
      name: "Виписка · синтетична",
      accountId: ACCOUNT,
      recipe: { columns: [{ column: 3, role: "amount" }] },
    });
  }, 30_000);

  it("IMP-09@poc AC5: the save sends the file's format signature from the parse view, so the next file of the format gets the template", async () => {
    const signature = { version: 1, columns: 3, header: ["дата", "рух коштів", "опис"], labels: ["рахунок"] };
    const { client, calls } = api({ fileFormat: { fingerprint: `fp1:${"a".repeat(64)}`, signature } });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    fireEvent.click(screen.getByRole("button", { name: "Зберегти як шаблон" }));
    const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва шаблону/ }), {
      target: { value: "Синтетичний банк" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await screen.findByText("Шаблон «Синтетичний банк» збережено.");
    const save = calls.find((c) => c.method === "POST" && c.path === "/v1/import/recipes")!;
    // The server's own signature, sent as it came: the browser never computes a fingerprint.
    expect(save.body).toEqual({
      name: "Синтетичний банк",
      accountId: ACCOUNT,
      recipe: expect.objectContaining({ columns: [{ column: 3, role: "amount" }] }),
      signature,
    });
  });

  it("IMP-09@poc FR 8: a file without a known format (no header, or an older server) saves the template without a signature", async () => {
    for (const fileFormat of [null, undefined]) {
      const { client, calls } = api(fileFormat === undefined ? {} : { fileFormat });
      await open(client);
      await screen.findByText("Показано рядків: 50 із 312");
      fireEvent.click(screen.getByRole("button", { name: "Зберегти як шаблон" }));
      const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
      fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва шаблону/ }), {
        target: { value: "Без формату" },
      });
      fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
      await screen.findByText("Шаблон «Без формату» збережено.");
      const save = calls.find((c) => c.method === "POST" && c.path === "/v1/import/recipes")!;
      expect(save.body).not.toHaveProperty("signature");
      cleanup();
    }
  });

  it("IMP-09@poc FR 8: an empty name is refused before any request", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    fireEvent.click(screen.getByRole("button", { name: "Зберегти як шаблон" }));
    const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await within(dialog).findByText(/Введіть назву шаблону/)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST" && c.path === "/v1/import/recipes")).toHaveLength(0);
  });

  it("IMP-09@poc FR 8: the scope «простір» saves without an account", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    fireEvent.click(screen.getByRole("button", { name: "Зберегти як шаблон" }));
    const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "Простір" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва шаблону/ }), {
      target: { value: "Спільний" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await screen.findByText("Шаблон «Спільний» збережено.");
    expect(calls.find((c) => c.path === "/v1/import/recipes" && c.method === "POST")!.body).toMatchObject({
      accountId: null,
    });
  });

  it("IMP-09@poc FR 8 error: a refused save shows the error and keeps the dialog", async () => {
    const { client } = api({ save: problem(409, "CONFLICT") });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    fireEvent.click(screen.getByRole("button", { name: "Зберегти як шаблон" }));
    const dialog = await screen.findByRole("dialog", { name: "Зберегти як шаблон" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Назва шаблону/ }), {
      target: { value: "Дубль" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    expect(await within(dialog).findByText(/Шаблон з такою назвою вже є/)).toBeTruthy();
  });
});

describe("IMP-09@poc FR 9, AC6 — «Формат змінився»", () => {
  it("IMP-09@poc AC6: a file with another format than its template shows «Формат змінився» before anything is applied, and the check asks for the review", async () => {
    const { client, calls } = api({ recipeFormat: "changed" });
    await open(client);
    expect(await screen.findByText("Формат змінився")).toBeTruthy();
    await screen.findByText("Показано рядків: 50 із 312");
    // The editor opens with the template's rules (read once from the import-recipes route).
    expect(calls.some((c) => c.method === "GET" && c.path === `/v1/import/recipes/${TPL}`)).toBe(true);
    expect(roleValue("A")).toBe("date");
    fireEvent.click(screen.getByRole("button", { name: "Перевірити на всьому файлі" }));
    const dialog = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
    await within(dialog).findByText("Змінено: 12");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    expect(isOff(within(dialog).getByRole("button", { name: "Прочитати за новими правилами" }))).toBe(true);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Я переглянув зміну формату" }));
    expect(isOff(within(dialog).getByRole("button", { name: "Прочитати за новими правилами" }))).toBe(false);
  });

  it("IMP-09@poc FR 9: a file in the format of its template has no warning", async () => {
    const { client } = api({ recipeFormat: "match" });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    expect(screen.queryByText("Формат змінився")).toBeNull();
  });
});

describe("IMP-09@poc FR 11, AC7 — keyboard and accessible names", () => {
  it("IMP-09@poc FR 11: every control is a native, focusable element with an accessible name; Esc clears the picked row", async () => {
    const { client } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    const controls = [
      ...document.querySelectorAll<HTMLElement>(".imr button, .imr select, .imr input"),
    ].filter((el) => !el.closest(".ws-stepper"));
    expect(controls.length).toBeGreaterThan(20);
    for (const el of controls) {
      // CMP-78@ui-base: the row numbers are radios with a roving tabindex: one tab stop in the group, the rest by arrows.
      if (el.getAttribute("role") !== "radio") {
        expect(el.getAttribute("tabindex"), el.outerHTML.slice(0, 160)).not.toBe("-1");
      }
      const named = (v: string | null | undefined) => (v ?? "").trim();
      const name =
        named(el.getAttribute("aria-label")) ||
        named(el.textContent) ||
        named(document.querySelector(`label[for="${el.id}"]`)?.textContent) ||
        named(el.closest("label")?.textContent) ||
        named(
          el
            .getAttribute("aria-labelledby")
            ?.split(" ")
            .map((id) => document.getElementById(id)?.textContent)
            .join(" "),
        );
      expect(name, el.outerHTML.slice(0, 160)).not.toBe("");
    }
    expect(document.querySelectorAll('.imr [role="radio"][tabindex="0"]')).toHaveLength(1);
    const row = screen.getByRole("radio", { name: "Позначити рядок 3" });
    fireEvent.click(row);
    expect(row.getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(row, { key: "Escape" });
    expect(row.getAttribute("aria-checked")).toBe("false");
  });
});

describe("IMP-09@poc — loading and error of the editor, and the pure model", () => {
  it("IMP-09@poc FR 1 states: a file that cannot be read shows the error with «Спробувати ще раз»", async () => {
    const { client } = api();
    const broken = fakeApi({});
    renderAt(`#${rulesPath(BATCH, F1)}`, broken.client);
    expect(await screen.findByText(/Не вдалося показати таблицю файлу/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    void client;
  });

  it("IMP-09@poc FR 2: the text table reads the encoding, the delimiter and the quotes of the recipe", () => {
    expect(withRole({ schemaVersion: 1 }, 3, "amount").columns).toEqual([{ column: 3, role: "amount" }]);
    expect(withRole(withRole({ schemaVersion: 1 }, 3, "amount"), 3, "").columns).toBeUndefined();
    expect(detectDelimiter("a;b;c\n1;2;3\n")).toBe(";");
    expect(parseDelimited('a;"b;c";d\n1;2;3', ";", '"', 10).rows).toEqual([
      ["a", "b;c", "d"],
      ["1", "2", "3"],
    ]);
    const bytes = new Uint8Array([0xd0, 0xe5, 0xe7, 0xf3, 0xeb, 0xfc, 0xf2, 0xe0, 0xf2]);
    expect(decodeBytes(bytes, "windows-1251")).toBe("Результат");
    expect(decodeBytes(bytes, "auto")).toBe("Результат");
  });
});

describe("UX-09@poc AC6 — «×» of the import wizard with unsaved changes on the step", () => {
  const edited = async (o: Over = {}) => {
    const a = api(o);
    await open(a.client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("C", "amount");
    return a;
  };
  const close = () => fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
  const unsaved = () => screen.findByRole("alertdialog", { name: "Зберегти зміни?" });

  it("UX-09@poc AC6: a changed rule not applied yet — «×» asks «Зберегти зміни?» inside the page with «Редагувати далі», «Не зберігати» and «Зберегти»; «Редагувати далі» keeps the editor and the change", async () => {
    await edited();
    close();
    const dialog = await unsaved();
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(expect.arrayContaining(["Редагувати далі", "Не зберігати", "Зберегти"]));
    expect(window.location.hash).toBe(`#${rulesPath(BATCH, F1)}`);
    fireEvent.click(within(dialog).getByRole("button", { name: "Редагувати далі" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Зберегти зміни?" })).toBeNull());
    expect(roleValue("C")).toBe("amount");
    expect(window.location.hash).toBe(`#${rulesPath(BATCH, F1)}`);
  });

  it("CMP-21@ds FR 6: the question of the rule editor names the parsing rules as not saved", async () => {
    await edited();
    close();
    expect((await unsaved()).textContent).toContain(
      "Правила розбору не збережено. Якщо не зберегти, введене зникне.",
    );
  });

  it("UX-09@poc AC6: «Не зберігати» leaves the wizard without writing anything", async () => {
    const { calls } = await edited();
    close();
    fireEvent.click(within(await unsaved()).getByRole("button", { name: "Не зберігати" }));
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
    expect(posts(calls, "reparse")).toHaveLength(0);
  });

  it("UX-09@poc AC6: «Зберегти» saves the rule through the whole-file check and its confirmation, then the wizard closes", async () => {
    const { calls } = await edited();
    close();
    fireEvent.click(within(await unsaved()).getByRole("button", { name: "Зберегти" }));
    const check = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
    await within(check).findByText("Змінено: 12");
    // Nothing is written before the confirmation (IMP-09 FR 7), and the wizard is still open.
    expect(posts(calls, "reparse")).toHaveLength(0);
    expect(window.location.hash).toBe(`#${rulesPath(BATCH, F1)}`);
    fireEvent.click(within(check).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(within(check).getByRole("button", { name: "Прочитати за новими правилами" }));
    await waitFor(() => expect(posts(calls, "reparse")).toHaveLength(1));
    expect(posts(calls, "reparse")[0]!.body).toMatchObject({
      recipe: { columns: [{ column: 3, role: "amount" }] },
    });
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
  });

  it("UX-09@poc AC6: «Зберегти», then «Скасувати» of the check keeps the editor; a later «×» asks again", async () => {
    await edited();
    close();
    fireEvent.click(within(await unsaved()).getByRole("button", { name: "Зберегти" }));
    const check = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
    await within(check).findByText("Змінено: 12");
    fireEvent.keyDown(check, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Перевірка на всьому файлі" })).toBeNull(),
    );
    expect(window.location.hash).toBe(`#${rulesPath(BATCH, F1)}`);
    close();
    expect(await unsaved()).toBeTruthy();
  });

  it("UX-09@poc AC6: with no unsaved change on the step «×» closes the wizard at once, without the dialog", async () => {
    const { client } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    close();
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
    expect(screen.queryByRole("alertdialog", { name: "Зберегти зміни?" })).toBeNull();
  });

  it("UX-09@poc AC6: a rule changed and changed back is not unsaved — «×» closes at once", async () => {
    const { client } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    const before = roleValue("C");
    pick("C", "amount");
    pick("C", before!);
    close();
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
  });

  it("UX-09@poc AC6: the dialog reads in English too", async () => {
    const { client } = api();
    window.location.hash = `#${rulesPath(BATCH, F1)}`;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <ImportWizardPage batchId={BATCH} step="rules" fileId={F1} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await screen.findByText("Rows shown: 50 of 312");
    fireEvent.click(screen.getByRole("button", { name: /^Role of column C / }));
    fireEvent.click(screen.getByRole("option", { name: "Amount" }));
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Save changes?" });
    expect(within(dialog).getByRole("button", { name: "Keep editing" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Don’t save" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeTruthy();
  });
});

describe("CMP-19@poc — banners of the rule editor use Banner", () => {
  it("CMP-19@poc AC3: «Формат змінився» is a polite warning Banner with the «!» marker, the heading and the text", async () => {
    const { client } = api({ recipeFormat: "changed" });
    await open(client);
    const banner = (await screen.findByText("Формат змінився")).closest(".ws-banner")!;
    expect(banner.getAttribute("role")).toBe("status");
    expect(banner.getAttribute("data-tone")).toBe("warning");
    expect(banner.querySelector(".ws-banner-marker")).not.toBeNull();
    expect(banner.querySelector(".ws-banner-text")).not.toBeNull();
  });

  it("CMP-19@poc AC1: the recipe errors are an alert Banner of the «error» tone with the list inside", async () => {
    const { client } = api({
      rows: {
        status: 422,
        body: {
          type: "about:blank",
          title: "x",
          status: 422,
          code: "RECIPE_INVALID",
          recipeErrors: [{ code: "INVALID_VALUE", path: "file.skipRows" }],
        },
      },
    });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    pick("A", "date");
    const alert = await screen.findByRole("alert");
    expect(alert.classList.contains("ws-banner")).toBe(true);
    expect(alert.getAttribute("data-tone")).toBe("error");
    expect(alert.querySelector("ul.imr-errors")).not.toBeNull();
  });
});

describe("IMP-09@main-flows FR 2, AC1 — the role list and the account in the live preview", () => {
  it("IMP-09@main-flows FR 2: the role list has category, subcategory, transfer flag, note and tags, and a chosen one goes into the recipe as the server's role code", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    const labels = roleOptions("B");
    for (const l of ["Категорія", "Підкатегорія", "Позначка переказу", "Нотатка", "Теги"])
      expect(labels).toContain(l);
    pick("B", "note");
    pick("E", "transfer-flag");
    await waitFor(() =>
      expect(lastRows(calls).columns).toEqual([
        { column: 2, role: "note" },
        { column: 5, role: "transfer-flag" },
      ]),
    );
  });

  it("IMP-09@main-flows AC1: with an account column mapped the live preview shows each row's account in its own column; without one there is no such column", async () => {
    const { client } = api({
      rows: (c) => {
        const mapped = ((bodyOf(c).recipe.columns ?? []) as { role: string }[]).some(
          (x) => x.role === "account",
        );
        return {
          status: 200,
          body: liveBody({
            rows: [
              liveRow(2, { account: mapped ? "Моно ··1234" : null }),
              liveRow(3, { account: mapped ? "Готівка" : null }),
            ],
          }),
        };
      },
    });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    await screen.findByText("SILPO 2");
    expect(screen.queryByRole("columnheader", { name: "Рахунок" })).toBeNull();
    pick("E", "account");
    await screen.findByText("Моно ··1234");
    expect(screen.getByText("Готівка")).toBeTruthy();
    expect(screen.getAllByRole("columnheader", { name: "Рахунок" }).length).toBeGreaterThan(0);
  });
});

describe("IMP-09@main-flows FR 3, AC2 — the bank statement's roles in the role list", () => {
  const HEAD = [
    "Дата",
    "Сума",
    "Комісія",
    "Сума у валюті операції",
    "Валюта операції",
    "Курс",
    "Категорія банку",
    "MCC",
  ];
  const ROW = ["05.10.2026", "-1234,50", "-12,35", "-30,00", "USD", "41,15", "Супермаркети", "5411"];
  const statement = (_c: Call, url: URL): Reply => {
    const from = Number(url.searchParams.get("from") ?? "1");
    return {
      status: 200,
      body: tableBody({
        columns: 8,
        width: 8,
        from,
        sheets: ["Виписка"],
        totalRows: 3,
        rows: [1, 2, 3].filter((r) => r >= from).map((r) => ({ row: r, cells: r === 1 ? HEAD : ROW })),
      }),
    };
  };
  const BANK = ["Комісія", "Оригінальна сума", "Оригінальна валюта", "Курс обміну", "Категорія банку", "MCC"];

  it("IMP-09@main-flows FR 3: every column's role list offers fee, original amount and currency, exchange rate, bank category and MCC, each chosen as the server's role code", async () => {
    const { client, calls } = api({ table: statement });
    await open(client);
    await screen.findByText("Курс");
    for (const c of ["A", "H"]) {
      const labels = roleOptions(c);
      for (const l of BANK) expect(labels).toContain(l);
    }
    const codes = ["fee", "original-amount", "original-currency", "exchange-rate", "bank-category", "mcc"];
    codes.forEach((code, i) => pick(String.fromCharCode(67 + i), code));
    await waitFor(() =>
      expect(lastRows(calls).columns).toEqual(codes.map((code, i) => ({ column: i + 3, role: code }))),
    );
  });

  it("IMP-09@main-flows AC2: in an XLSX statement the list above «Курс» has the six roles; «Курс обміну» chosen and saved, the recipe has it for «Курс» and the file is re-read", async () => {
    const { client, calls } = api({ table: statement });
    await open(client);
    await screen.findByText("Курс");
    expect(HEAD[5]).toBe("Курс");
    const labels = roleOptions("F");
    for (const l of BANK) expect(labels).toContain(l);
    pick("A", "date");
    pick("B", "amount");
    pick("F", "exchange-rate");
    await waitFor(() => expect(lastRows(calls).columns).toContainEqual({ column: 6, role: "exchange-rate" }));
    fireEvent.click(screen.getByRole("button", { name: "Перевірити на всьому файлі" }));
    const dialog = await screen.findByRole("dialog", { name: "Перевірка на всьому файлі" });
    await within(dialog).findByText("Змінено: 12");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Так, прочитати/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Прочитати за новими правилами" }));
    await waitFor(() => expect(posts(calls, "reparse")).toHaveLength(1));
    expect(posts(calls, "reparse")[0]!.body).toMatchObject({
      confirmed: true,
      recipe: {
        columns: [
          { column: 1, role: "date" },
          { column: 2, role: "amount" },
          { column: 6, role: "exchange-rate" },
        ],
      },
    });
  });
});

const col = (column: number, header: string, role: string, part: "day" | "month" | "year" | null = null) => ({
  column,
  header,
  role,
  part,
});
const READ = [
  col(1, "Дата", "date"),
  col(2, "Опис", "description"),
  col(3, "Сума", "amount"),
  col(4, "Залишок", "ignore", "day"),
  col(5, "Валюта", "ignore", "month"),
];

describe("IMP-06@main-flows FR 1 — the roles the engine detected are shown, and changing one reads the file again", () => {
  it("IMP-06@main-flows FR 1: with no choice of the person every column shows the role the system detected, in plain words, and who chose it", async () => {
    const { client } = api({ rows: { status: 200, body: liveBody({ columns: READ }) } });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    await waitFor(() => expect(roleValue("A")).toBe("date"));
    expect(roleValue("B")).toBe("description");
    expect(roleValue("C")).toBe("amount");
    const block = screen.getByRole("region", { name: /Як система прочитала колонки/ });
    expect(within(block).getAllByText("визначила система")).toHaveLength(5);
    expect(within(block).getByText("Частина дати: день")).toBeTruthy();
    expect(within(block).getAllByText("Сума")).toHaveLength(2); // the header and the role
    expect(within(block).queryByText("amount")).toBeNull();
    expect(screen.queryByTestId("date-from-parts")).toBeNull(); // no year column: no date from parts
  });

  it("IMP-06@main-flows FR 1: the date made from the day, the month and the year says so; a change of a role is sent as the person's rule and the file is read again", async () => {
    const day = [
      col(1, "Day", "ignore", "day"),
      col(2, "Month", "ignore", "month"),
      col(3, "Year", "ignore", "year"),
    ];
    const { client, calls } = api({ rows: { status: 200, body: liveBody({ columns: day }) } });
    await open(client);
    expect((await screen.findByTestId("date-from-parts")).textContent).toBe(
      "Дату складено з трьох колонок: Day, Month, Year.",
    );
    const before = posts(calls, "reparse/rows").length;
    pick("A", "date");
    await waitFor(() => expect(posts(calls, "reparse/rows").length).toBeGreaterThan(before));
    expect(lastRows(calls).columns).toEqual([{ column: 1, role: "date" }]);
    expect(roleValue("A")).toBe("date");
    expect(screen.getAllByText("ваш вибір")).toHaveLength(1);
  });
});

describe("IMP-06@main-flows FR 1, IMP-09@main-flows FR 2 — the select above a column and the reading block agree", () => {
  // The shape of the synthetic table user-table-dmy.fixture.ts: the id, then Day, Month, Year, then the date-and-time column.
  const DMY = [
    col(1, "Transaction ID", "reference"),
    col(2, "Day", "ignore", "day"),
    col(3, "Month", "ignore", "month"),
    col(4, "Year", "ignore", "year"),
    col(5, "Дата i час операції", "date"),
  ];

  it("IMP-06@main-flows FR 1: a column read as a part of the date shows that part in the select, as the block does, and any other role replaces it", async () => {
    const { client, calls } = api({ rows: { status: 200, body: liveBody({ columns: DMY }) } });
    await open(client);
    const block = await screen.findByRole("region", { name: /Як система прочитала колонки/ });
    await within(block).findByText("Частина дати: день");
    const shown = shownRole;
    expect(shown("B")).toBe("Частина дати: день (визначила система)");
    expect(shown("C")).toBe("Частина дати: місяць (визначила система)");
    expect(shown("D")).toBe("Частина дати: рік (визначила система)");
    expect(within(block).getByText("Частина дати: місяць")).toBeTruthy();
    expect(within(block).getByText("Частина дати: рік")).toBeTruthy();
    expect(shown("A")).toBe("Референс");
    pick("B", "note");
    await waitFor(() => expect(lastRows(calls).columns).toEqual([{ column: 2, role: "note" }]));
    expect(shown("B")).toBe("Нотатка");
    expect(roleOptions("B").some((label) => label!.startsWith("Частина дати"))).toBe(false);
  });

  it("IMP-09@main-flows FR 2: the date column is the source and the three parts only a fallback — the select says «Дата» and the note says so", async () => {
    const { client } = api({ rows: { status: 200, body: liveBody({ columns: DMY }) } });
    await open(client);
    expect((await screen.findByTestId("date-from-parts")).textContent).toBe(
      "Дату беруть з колонки E; де її немає — складають з Day, Month, Year.",
    );
    expect(roleValue("E")).toBe("date");
    const block = screen.getByRole("region", { name: /Як система прочитала колонки/ });
    expect(within(block).getByText("Дата")).toBeTruthy();
  });

  it("IMP-09@main-flows FR 2: with the date column ignored by the person the date is made from the parts alone, and the note says that", async () => {
    const { client } = api({ rows: { status: 200, body: liveBody({ columns: DMY }) } });
    await open(client);
    await screen.findByTestId("date-from-parts");
    pick("E", "ignore");
    await waitFor(() =>
      expect(screen.getByTestId("date-from-parts").textContent).toBe(
        "Дату складено з трьох колонок: Day, Month, Year.",
      ),
    );
  });
});

describe("IMP-08@main-flows FR 3 — the rows that were not read", () => {
  const unread = (count: number) => ({
    count,
    examples: [
      { row: 41, reason: "no-date" },
      { row: 42, reason: "no-amount" },
      { row: 43, reason: "date-unrecognised" },
    ],
  });

  it("IMP-08@main-flows FR 3: the block says how many rows are not read (the real count), what it means and shows examples with their reasons", async () => {
    const { client } = api({ rows: { status: 200, body: liveBody({ columns: READ, unread: unread(30) }) } });
    await open(client);
    const block = await screen.findByTestId("unread-rows");
    expect(
      within(block).getByText(
        "Інші 30 рядків не схожі на транзакції (немає дати або суми), їх не буде імпортовано.",
      ),
    ).toBeTruthy();
    expect(within(block).getByText("Рядок 41 — немає дати")).toBeTruthy();
    expect(within(block).getByText("Рядок 42 — немає суми")).toBeTruthy();
    expect(within(block).getByText("Рядок 43 — дату не розпізнано")).toBeTruthy();
  });

  it("IMP-08@main-flows FR 3: the count agrees with the noun — one row, two rows, a whole table read", async () => {
    for (const [count, text] of [
      [1, "Інший 1 рядок не схожий на транзакцію (немає дати або суми), його не буде імпортовано."],
      [2, "Інші 2 рядки не схожі на транзакції (немає дати або суми), їх не буде імпортовано."],
      [0, "Усі рядки таблиці розібрано."],
    ] as const) {
      const { client } = api({
        rows: { status: 200, body: liveBody({ columns: READ, unread: unread(count) }) },
      });
      await open(client);
      const block = await screen.findByTestId("unread-rows");
      expect(within(block).getByText(text)).toBeTruthy();
      cleanup();
    }
  });
});

describe("IMP-09@main-flows FR 2 — the reading block shows the person's own role", () => {
  it("IMP-09@main-flows FR 2: a role of the person's own table (note) or «ignore» over a date part is shown as chosen, not as the engine reads it", async () => {
    const cols = [col(1, "Day", "ignore", "day"), col(2, "Деталі", "description"), col(3, "Сума", "amount")];
    // The server reads a user role as «ignore» (it is no figure of the engine's) and keeps the date part of an ignored day.
    const after = [col(1, "Day", "ignore", "day"), col(2, "Деталі", "ignore"), col(3, "Сума", "amount")];
    const { client, calls } = api({
      rows: (c: Call) => ({
        status: 200,
        body: liveBody({
          columns: ((bodyOf(c).recipe.columns ?? []) as unknown[]).length > 0 ? after : cols,
        }),
      }),
    });
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    const block = await screen.findByRole("region", { name: /Як система прочитала колонки/ });
    await within(block).findByText("Опис");
    pick("B", "note");
    pick("A", "ignore");
    await waitFor(() => expect(lastRows(calls).columns).toHaveLength(2), { timeout: 4000 });
    await waitFor(() => expect(within(block).getAllByText("ваш вибір")).toHaveLength(2));
    const item = (letter: string) => within(block).getByText(letter).closest("li")!;
    await waitFor(() => expect(within(item("B")).getByText("Нотатка")).toBeTruthy());
    expect(within(item("B")).queryByText("Ігнорувати")).toBeNull();
    expect(within(item("A")).getByText("Ігнорувати")).toBeTruthy();
    expect(within(item("A")).queryByText("Частина дати: день")).toBeNull();
  }, 15_000);
});

describe("ENG-06@engine FR 8 — the columns of a file the new engine read", () => {
  const column = (column: number, header: string | null, role: string) => ({ column, header, role });
  const engine = {
    tables: [
      {
        firstRecord: 0,
        rows: 3,
        columns: [
          column(0, "Date", "date"),
          column(1, "Posted", "posting-date"),
          column(2, "Branch code", "unused"),
        ],
      },
    ],
  };

  it("ENG-06@engine FR 8: each column shows its role, and the one without a role says «не використано»", async () => {
    const { client } = api({ engine });
    await open(client);
    const list = (await screen.findByRole("heading", { name: "Як система прочитала колонки" })).closest(
      "section",
    )!;
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => [...li.querySelectorAll(":scope > span")].map((x) => x.textContent)),
    ).toEqual([
      ["ADate", "дата"],
      ["BPosted", "дата проведення"],
      ["CBranch code", "не використано"],
    ]);
  });

  it("ENG-06@engine AC4: a column without a role says «не використано» with no reason, every other one its role and why", async () => {
    const based = (at: number, header: string, role: string | null, basis: string, because: string) => ({
      column: at,
      header,
      role,
      basis,
      because,
    });
    const columns = [
      based(0, "Date", "date", "proof", "cell-shape"),
      based(1, "Amount", "amount", "proof", "balance-chain"),
      based(2, "Details", "description", "strong", "cell-shape"),
      based(3, "Balance", "balance", "person", "person-answer"),
      based(4, "Код філії", "unused", "strong", "same-in-all-rows"),
      based(5, "Other", null, "open", "no-proof"),
    ];
    const { client } = api({ engine: { tables: [{ firstRecord: 0, rows: 3, columns }] } });
    await open(client);
    const list = (await screen.findByRole("heading", { name: "Як система прочитала колонки" })).closest(
      "section",
    )!;
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => [...li.querySelectorAll(":scope > span")].map((x) => x.textContent)),
    ).toEqual([
      ["ADate", "дата", "за назвою або виглядом колонки"],
      ["BAmount", "сума", "визначено за числами файлу"],
      ["CDetails", "опис", "за назвою або виглядом колонки"],
      ["DBalance", "залишок", "ви так вибрали"],
      ["EКод філії", "не використано"],
      ["FOther", "не використано", "ще не з’ясовано"],
    ]);
  });

  it("ENG-05@engine FR 4: a sum proven by the printed rate is told as determined by the file's numbers", async () => {
    const columns = [
      { column: 0, header: "Amount", role: "amount", basis: "proof", because: "printed-rate" },
    ];
    const { client } = api({ engine: { tables: [{ firstRecord: 0, rows: 3, columns }] } });
    await open(client);
    const list = (await screen.findByRole("heading", { name: "Як система прочитала колонки" })).closest(
      "section",
    )!;
    expect(within(list).getByText("визначено за числами файлу")).toBeTruthy();
  });

  it("ENG-06@engine FR 7: a proof stored without its code gives no reason", async () => {
    const columns = [{ column: 0, header: "Amount", role: "amount", basis: "proof" }];
    const { client } = api({ engine: { tables: [{ firstRecord: 0, rows: 3, columns }] } });
    await open(client);
    const list = (await screen.findByRole("heading", { name: "Як система прочитала колонки" })).closest(
      "section",
    )!;
    expect(within(list).getByRole("listitem").textContent).toBe("AAmountсума");
  });

  it("ENG-06@engine FR 8: with two tables each column says its table, the letters repeating", async () => {
    const { client } = api({
      engine: { tables: [engine.tables[0], { ...engine.tables[0], firstRecord: 9 }] },
    });
    await open(client);
    await screen.findByRole("heading", { name: "Як система прочитала колонки" });
    expect(screen.getAllByText("таблиця 1")).toHaveLength(3);
    expect(screen.getAllByText("таблиця 2")).toHaveLength(3);
  });

  it("ENG-06@engine FR 8: a file read the old way asks for no reading", async () => {
    const { client, calls } = api();
    await open(client);
    await screen.findByText("Показано рядків: 50 із 312");
    expect(calls.filter((c) => c.path === `${BASE}/reading`)).toEqual([]);
  });
});
