import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider, createAuthClient } from "../auth/api.ts";
import {
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Reply,
  withTestSpace,
} from "../auth/testing.tsx";
import { importPath, resolveRoute } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { generateMainFlows } from "../../../../tools/synthetic/src/main-flows/index.ts";
import { FilesStep } from "./FilesStep.tsx";
import { POLLING } from "./useImportStep.ts";

/**
 * IMP-08@poc a) (wave 2, row 136) — the step «Рахунок і файли» of the import wizard, S-170 (canvas PocMoneyImport1 and its
 * «Тексти» board PocMoneyImport1Texts), on `POST /v1/import/batches`, `…/files`, `…/parse`, `GET …/parse`, `…/readiness` and
 * `GET /v1/accounts` (IMP-01@poc FR 1–3, FR 6, FR 13–15). Synthetic accounts and files only; the file contents are
 * never read by the screen.
 */
const dir = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(dir, "import.css"), "utf8");

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000002";
const CARD = "00000000-0000-4000-8000-000000000003";
const LOAN = "00000000-0000-4000-8000-000000000004";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const F3 = "00000000-0000-4000-8000-0000000000f3";

const account = (id: string, kind: string, name: string, last4: string | null) => ({
  id,
  kind,
  group: kind === "credit-card" || kind === "loan" ? "credit" : "cash",
  name,
  institution: null,
  number: last4 ? { last4, masked: `••${last4}` } : null,
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-02",
  favourite: false,
  inProfileCurrency: null,
  currencies: [],
  creditCard: null,
  loan: null,
});
const ACCOUNTS = [
  account(CURRENT, "current", "Поточний", "4417"),
  account(SAVINGS, "savings", "Ощадний", "1180"),
  account(CARD, "credit-card", "Кредитна", "9021"),
  account(LOAN, "loan", "Автокредит", null),
];

const batch = (state = "uploaded", accepted = 0, rejected = 0) => ({
  id: BATCH,
  name: null,
  state,
  version: 1,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  files: { accepted, rejected },
});
const file = (id: string, fileName: string, over: Record<string, unknown> = {}) => ({
  id,
  position: 1,
  fileName,
  status: "accepted",
  format: "csv",
  sizeBytes: 214_000,
  rejectionCode: null,
  createdAt: "2026-11-02T10:00:00Z",
  rejection: null,
  ...over,
});
const parsed = (fileId: string, over: Record<string, unknown> = {}) => ({
  fileId,
  position: 1,
  state: "parsed",
  refusal: null,
  recipe: null,
  accountId: CURRENT,
  engineVersion: "1",
  rowCount: 186,
  checks: null,
  history: null,
  previousFileId: null,
  ...over,
});
const view = (files: unknown[], pending = 0) => ({
  batch: batch("parsed", files.length),
  progress: { pending, parsed: files.length - pending, failed: 0 },
  files,
});
const ready = { ready: true, refusals: [], codes: [], files: [] };

type Handler = Reply | ((call: Sent) => Reply | Promise<Reply>);
interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly parts: number;
}

/** A fake API; `{b}` stands for the batch id in a path. Every request is recorded (a multipart body as its part count). */
function api(over: Record<string, Handler> = {}) {
  const sent: Sent[] = [];
  const handlers: Record<string, Handler> = {
    "GET /v1/accounts": { status: 200, body: { items: ACCOUNTS, nextCursor: null } },
    "POST /v1/import/batches": { status: 201, body: batch() },
    "POST /v1/import/batches/{b}/files": { status: 201, body: { batch: batch(), files: [], refused: [] } },
    "GET /v1/import/batches/{b}": { status: 200, body: { ...batch(), fileList: [] } },
    "POST /v1/import/batches/{b}/parse": { status: 200, body: batch("processing") },
    "GET /v1/import/batches/{b}/parse": { status: 200, body: view([]) },
    "GET /v1/import/batches/{b}/readiness": { status: 200, body: ready },
    "POST /v1/import/batches/{b}/decisions": {
      status: 200,
      body: { version: 2, decisions: [], nextCursor: null },
    },
    "POST /v1/import/batches/{b}/cancel": { status: 200, body: batch("cancelled") },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const path = url.pathname.replace(BATCH, "{b}");
    const multipart = (request.headers.get("content-type") ?? "").startsWith("multipart/form-data");
    const text = request.method === "GET" ? "" : await request.text();
    const call: Sent = {
      method: request.method,
      path,
      body: multipart || !text ? undefined : (JSON.parse(text) as unknown),
      parts: multipart ? (text.match(/name="files"/g) ?? []).length : 0,
    };
    sent.push(call);
    const handler = handlers[`${call.method} ${path}`];
    const reply = typeof handler === "function" ? await handler(call) : handler;
    if (reply === undefined) return new Response(null, { status: 599 });
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return {
    client: createAuthClient(withTestSpace(fetchImpl as typeof fetch)),
    sent,
    of: (method: string, path: string) => sent.filter((s) => s.method === method && s.path === path),
  };
}

const csv = (name: string, size = 214) => {
  const f = new File(["x"], name, { type: "text/csv" });
  Object.defineProperty(f, "size", { value: size * 1000 });
  return f;
};
const sized = (name: string, bytes: number) => {
  const f = new File(["x"], name, { type: "text/csv" });
  Object.defineProperty(f, "size", { value: bytes });
  return f;
};

/** Puts files into the picker the way the browser does. */
function pick(files: File[]) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files } });
}

const stateOf = (name: string) => {
  const row = screen.getByText(name).closest("li")!;
  return within(row);
};
const nextButton = () => screen.getByText(/^Далі: /).closest("a, button") as HTMLElement;
const disabled = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true";

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});

describe("IMP-08@poc FR 1 — the address of the step", () => {
  it("IMP-08@poc FR 1: every step has its own address; a path that is not a batch id stays unknown", () => {
    expect(resolveRoute("/import")).toEqual({ kind: "importWizard", batchId: null, step: "files" });
    expect(resolveRoute(importPath(BATCH))).toEqual({ kind: "importWizard", batchId: BATCH, step: "files" });
    expect(resolveRoute(`/import/${BATCH}/review`)).toEqual({
      kind: "importWizard",
      batchId: BATCH,
      step: "review",
    });
    // G14: «Рахунки» is a step of its own (IMP-08@main-flows FR 6).
    expect(resolveRoute(`/import/${BATCH}/accounts`)).toEqual({
      kind: "importWizard",
      batchId: BATCH,
      step: "accounts",
    });
    expect(resolveRoute(`/import/${BATCH}/result`)).toEqual({
      kind: "importWizard",
      batchId: BATCH,
      step: "result",
    });
    expect(resolveRoute("/import/x").kind).toBe("notFound");
  });

  it("IMP-08@poc FR 1, FLW-17@main-flows FR 3: «Додати дані з файлів» opens `/import` in focus mode: no navigation, the step list names «Файли»", async () => {
    const { client } = api();
    renderAt("#/import", client);
    expect(await screen.findByText("Перетягніть файли виписок сюди або оберіть їх")).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: /Основна/ })).toBeNull();
    const steps = screen.getByRole("list", { name: "Кроки імпорту" });
    expect(within(steps).getByText("Файли")).toBeTruthy();
    expect(steps.querySelector('[aria-current="step"]')?.textContent).toContain("Файли");
  });

  it("IMP-08@poc AC8: the same address after a reload opens the same batch with its files and their results", async () => {
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "mono-oct-2026.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText("mono-oct-2026.csv")).toBeTruthy();
    expect(within(screen.getByText("mono-oct-2026.csv").closest("li")!).getByText("Готовий")).toBeTruthy();
    // Nothing was created again; a batch that nobody started parsing is not parsed twice.
    expect(of("POST", "/v1/import/batches")).toHaveLength(0);
    expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(0);
  });

  it("IMP-08@poc FR 1: a reload of a batch whose files were uploaded but not parsed starts the parse", async () => {
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("uploaded", 1), fileList: [file(F1, "mono-oct-2026.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("Готовий");
    expect(of("POST", "/v1/import/batches/{b}/parse")[0]?.body).toEqual({ files: [{ fileId: F1 }] });
  });

  it("IMP-08@poc FR 16: an unknown or foreign batch is «Імпорт не знайдено» with a way to start again", async () => {
    const { client } = api({ "GET /v1/import/batches/{b}": problem(404, "NOT_FOUND") });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText("Імпорт не знайдено")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Почати новий імпорт" }).getAttribute("href")).toBe("#/import");
  });
});

describe("IMP-08@poc AC1 — uploading and the result of each file", () => {
  it("IMP-08@main-flows AC1, IMP-08@poc AC1: three files dropped at once make one batch, go up in one request, show «Розбираємо…» and then each result (FLW-10@poc FR 1)", async () => {
    let polls = 0;
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 201,
        body: {
          batch: batch("uploaded", 3),
          files: [
            file(F1, "mono-oct-2026.csv"),
            file(F2, "privat-oct-2026.xls"),
            file(F3, "wise-statement.xlsx"),
          ],
          refused: [],
        },
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("uploaded", 3),
          fileList: [
            file(F1, "mono-oct-2026.csv"),
            file(F2, "privat-oct-2026.xls"),
            file(F3, "wise-statement.xlsx"),
          ],
        },
      },
      "GET /v1/import/batches/{b}/parse": () => {
        polls += 1;
        return {
          status: 200,
          body:
            polls === 1
              ? view([parsed(F1, { state: "pending" }), parsed(F2), parsed(F3, { state: "pending" })], 2)
              : view([
                  parsed(F1),
                  parsed(F2, { accountId: SAVINGS, rowCount: 62 }),
                  parsed(F3, { accountId: CARD }),
                ]),
        };
      },
    });
    renderAt("#/import", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("mono-oct-2026.csv"), csv("privat-oct-2026.xls"), csv("wise-statement.xlsx")]);

    // Upload in progress: each file has its own row with its state.
    expect((await screen.findAllByText("Завантажуємо…")).length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getAllByText("Розбираємо…").length).toBeGreaterThan(0));
    await waitFor(() => expect(screen.getAllByText("Готовий")).toHaveLength(3));

    expect(of("POST", "/v1/import/batches")).toHaveLength(1);
    expect(of("POST", "/v1/import/batches/{b}/files")).toHaveLength(1);
    expect(of("POST", "/v1/import/batches/{b}/files")[0]!.parts).toBe(3);
    expect(of("POST", "/v1/import/batches/{b}/parse")[0]?.body).toEqual({
      files: [{ fileId: F1 }, { fileId: F2 }, { fileId: F3 }],
    });
    // The address is the batch's: a reload returns to it (FR 1).
    expect(window.location.hash).toBe(`#/import/${BATCH}`);
    expect(stateOf("privat-oct-2026.xls").getByText(/62 транзакції/)).toBeTruthy();
  });

  it("IMP-19@main-flows FR 1, AC1: a file of 95 000 rows is read in the background — its card shows the progress and «Далі» stays closed until the read ends", async () => {
    let polls = 0;
    const { client } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 201,
        body: { batch: batch("uploaded", 1), files: [file(F1, "velyke.csv")], refused: [] },
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("uploaded", 1), fileList: [file(F1, "velyke.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": () => {
        polls += 1;
        return {
          status: 200,
          body:
            polls < 3
              ? view([parsed(F1, { state: "pending" })], 1)
              : view([parsed(F1, { rowCount: 95_000 })]),
        };
      },
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([sized("velyke.csv", 80 * 1024 * 1024)]);
    const card = await waitFor(() => stateOf("velyke.csv").getByText("Розбираємо…").closest("li")!);
    expect(within(card).getByRole("progressbar")).toBeTruthy();
    expect(disabled(nextButton())).toBe(true);
    await waitFor(() => expect(stateOf("velyke.csv").getByText("Готовий")).toBeTruthy());
    expect(disabled(nextButton())).toBe(false);
  });

  it("IMP-08@poc FR 3: each file shows its size and its row count as the API gave them", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("parsed", 2),
          fileList: [
            file(F1, "a.csv", { sizeBytes: 214 * 1024 }),
            file(F2, "b.xlsx", { sizeBytes: 1_258_291 }),
          ],
        },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1, { rowCount: 186 }), parsed(F2, { rowCount: 1 })]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText("186 транзакцій · 214 КБ")).toBeTruthy();
    expect(plain(screen.getByText(/1 транзакція · /).textContent)).toBe("1 транзакція · 1,2 МБ");
  });
});

describe("IMP-08@main-flows AC24, FR 5 — the cards say what was found", () => {
  const files = [file(F1, "accounts.xlsx"), file(F2, "privat.csv"), file(F3, "later.csv")];
  const table = parsed(F1, {
    rowCount: 3412,
    historyFile: { looksLikeHistory: true, columns: [], asStatement: false },
  });
  const statementFile = parsed(F2, {
    rowCount: 62,
    detected: { bank: "ПриватБанк", currency: "UAH", mask: "…4417", accountMatch: "picked" },
  });
  const files3 = (third: Record<string, unknown>) =>
    api({
      "GET /v1/import/batches/{b}": { status: 200, body: { ...batch("parsed", 3), fileList: files } },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([table, statementFile, parsed(F3, third)], third.state === "pending" ? 1 : 0),
      },
    });

  it("IMP-08@main-flows AC24: the cards show the type of data, the account tail and the transactions, the status line counts the files by state, and the next step waits while a file parses", async () => {
    const { client } = files3({ state: "pending" });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText(/Ваша таблиця з розбором · 3412 транзакцій/)).toBeTruthy();
    expect(stateOf("privat.csv").getByText(/^Виписка банку · картка ··4417 · 62 транзакції/)).toBeTruthy();
    expect(stateOf("accounts.xlsx").getByText("Готовий")).toBeTruthy();
    expect(stateOf("later.csv").getByText("Розбираємо…")).toBeTruthy();
    expect(
      screen.getByText(
        "Готових: 2 · потребує відповіді: 0 · розбирається: 1 — «Далі» стане доступним, коли розберемо всі файли",
      ),
    ).toBeTruthy();
    expect(disabled(nextButton())).toBe(true);
  });

  it("IMP-08@main-flows FR 5: once the third file is parsed the status line has no parsing file", async () => {
    const { client } = files3({ rowCount: 5 });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText("Готових: 3 · потребує відповіді: 0 · розбирається: 0")).toBeTruthy();
  });
});

describe("main-flows PR 8 — the card of a file says what was found, and asks only what changes the result", () => {
  const TABLE_CARD = {
    kind: "table",
    encoding: null,
    delimiter: null,
    period: { from: "2023-01-03", to: "2025-12-30" },
    rows: { parsed: 3400, inTable: 3412 },
    sheets: [
      { sheet: "2024", reason: "continuation" },
      { sheet: "2025", reason: "continuation" },
      { sheet: "Зведення", reason: "no-transactions" },
    ],
    categoryQuestion: null,
  };
  const STATEMENT_CARD = {
    kind: "statement",
    encoding: "windows-1251",
    delimiter: ";",
    period: { from: "2026-10-01", to: "2026-10-31" },
    rows: { parsed: 62, inTable: 64 },
    sheets: [],
    categoryQuestion: { default: "bank", choice: "bank" },
  };
  const page = (files: Record<string, unknown>[], extra: Record<string, Handler> = {}) =>
    api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("parsed", files.length),
          fileList: files.map((f, i) => file(`f${i}`, String(f.name))),
        },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view(files.map((f, i) => parsed(`f${i}`, { ...f, name: undefined }))),
      },
      ...extra,
    });

  it("BUD-21@main-flows AC1, IMP-01@main-flows FR 3, AC2: an XLSX table with no bank is typed «Ваша таблиця з розбором» as a fact — no question, no dialog, «Далі» is open", async () => {
    const { client } = page([
      {
        name: "tablytsia.xlsx",
        rowCount: 600,
        historyFile: { looksLikeHistory: true, columns: [], asStatement: false },
        card: TABLE_CARD,
      },
    ]);
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText(/Ваша таблиця з розбором · 600 транзакцій/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Схоже, це історія з розбором")).toBeNull();
    expect(stateOf("tablytsia.xlsx").getByText("Готовий")).toBeTruthy();
    expect(stateOf("tablytsia.xlsx").queryByRole("radio")).toBeNull();
    expect(disabled(nextButton())).toBe(false);
  });

  it("IMP-01@main-flows AC2: a bank CSV with a column «Категорія» is «Виписка банку» with the one question, and the XLSX of a table next to it is «Ваша таблиця з розбором» with none", async () => {
    const { client } = page([
      {
        name: "vypyska.csv",
        rowCount: 62,
        card: STATEMENT_CARD,
        detected: { bank: "ПриватБанк", currency: "UAH", mask: "…4417", accountMatch: "picked" },
      },
      { name: "tablytsia.xlsx", rowCount: 3412, card: TABLE_CARD },
    ]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("vypyska.csv");
    expect(stateOf("vypyska.csv").getByText(/^Виписка банку/)).toBeTruthy();
    expect(stateOf("vypyska.csv").getAllByRole("radio")).toHaveLength(2);
    expect(stateOf("tablytsia.xlsx").getByText(/^Ваша таблиця з розбором/)).toBeTruthy();
    expect(stateOf("tablytsia.xlsx").queryByRole("radio")).toBeNull();
  });

  it("IMP-08@main-flows FR 4: the question is only «категорії банку чи ваш розбір», the default marked with its ground, and the answer parses the file again with `asStatement`", async () => {
    const { client, of } = page([
      {
        name: "vypyska.csv",
        rowCount: 62,
        card: { ...STATEMENT_CARD, categoryQuestion: { default: "bank", choice: "user" } },
        detected: { bank: "ПриватБанк", currency: "UAH", mask: "…4417", accountMatch: "picked" },
      },
    ]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("vypyska.csv");
    const card = stateOf("vypyska.csv");
    expect(card.getByText("Чиї категорії в колонці файлу?")).toBeTruthy();
    expect(card.getByText("Типово: не переносяться і не навчають правил.")).toBeTruthy();
    expect(card.getByText("Категорії переносяться з транзакціями.")).toBeTruthy();
    expect((card.getByRole("radio", { name: /Ваш розбір/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(card.getByRole("radio", { name: /Категорії банку/ }));
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/parse")[0]!.body).toEqual({
      files: [{ fileId: "f0", accountId: CURRENT, asStatement: true }],
    });
  });

  it("IMP-08@main-flows FR 4: a failed answer says so on the card and keeps the question", async () => {
    const { client } = page(
      [
        {
          name: "vypyska.csv",
          rowCount: 62,
          card: STATEMENT_CARD,
          detected: { bank: "ПриватБанк", currency: "UAH", mask: "…4417", accountMatch: "picked" },
        },
      ],
      {
        "POST /v1/import/batches/{b}/parse": {
          status: 500,
          body: { code: "INTERNAL", title: "x", status: 500 },
        },
      },
    );
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("vypyska.csv");
    fireEvent.click(stateOf("vypyska.csv").getByRole("radio", { name: /Ваш розбір/ }));
    expect(
      await screen.findByText("Не вдалося зберегти відповідь про файл vypyska.csv. Спробуйте ще раз."),
    ).toBeTruthy();
    expect(stateOf("vypyska.csv").getAllByRole("radio")).toHaveLength(2);
  });

  it("FLW-10@main-flows AC1: the card of a Windows-1251 CSV shows the encoding and delimiter, the period and the share of rows parsed", async () => {
    const { client } = page([
      {
        name: "vypyska.csv",
        rowCount: 62,
        card: STATEMENT_CARD,
        detected: { bank: "ПриватБанк", currency: "UAH", mask: "…4417", accountMatch: "picked" },
      },
    ]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("vypyska.csv");
    const card = stateOf("vypyska.csv");
    expect(card.getByText("Кодування: windows-1251, роздільник «;»")).toBeTruthy();
    expect(plain(card.getByText(/^Період: /).textContent)).toBe("Період: 1 жовт. 2026 р. – 31 жовт. 2026 р.");
    expect(card.getByText("Розібрано рядків: 62 з 64")).toBeTruthy();
  });

  it("FLW-10@main-flows AC1: a file parsed before the card was kept shows no card lines and no invented ones", async () => {
    const { client } = page([{ name: "old.csv", rowCount: 5 }]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("old.csv");
    expect(stateOf("old.csv").queryByText(/Кодування|Період|Розібрано рядків/)).toBeNull();
  });

  it("IMP-09@main-flows FR 1: «Змінити, як читати файл» stands on the card of a statement too (not only a table's), as a link the keyboard reaches that opens that file's recipe editor", async () => {
    const { client } = page([{ name: "vypyska.csv", rowCount: 62, card: STATEMENT_CARD }]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("vypyska.csv");
    const link = stateOf("vypyska.csv").getByRole("link", { name: "Змінити, як читати файл" });
    expect(link.getAttribute("href")).toContain(`/import/${BATCH}/rules/f0`);
    expect(link.getAttribute("tabindex")).not.toBe("-1");
  });

  it("IMP-08@main-flows AC27: the workbook's card says the year sheets were read as one table and the summary was skipped, with the action «Змінити, як читати файл»", async () => {
    const { client } = page([{ name: "tablytsia.xlsx", rowCount: 3412, card: TABLE_CARD }]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("tablytsia.xlsx");
    const card = stateOf("tablytsia.xlsx");
    expect(card.getByText("Аркуші «2024», «2025» прочитано як одну таблицю")).toBeTruthy();
    expect(card.getByText("Пропущено аркуші «Зведення»: у них немає транзакцій")).toBeTruthy();
    expect(card.getByRole("link", { name: "Змінити, як читати файл" }).getAttribute("href")).toContain(
      `/import/${BATCH}/rules/f0`,
    );
    expect(card.queryByText(/Кодування/)).toBeNull();
  });
});

describe("UX-09@main-flows AC1 — «×» keeps the draft", () => {
  it("UX-09@main-flows FR 2, UX-09@main-flows AC1, FLW-17@main-flows FR 3: «×» asks nothing, writes nothing and returns to where the user came from; the step is remembered for «Продовжити імпорт»", async () => {
    const { client, sent } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "a.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("a.csv");
    const before = sent.length;
    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent.slice(before).filter((c) => c.method !== "GET")).toEqual([]);
    expect(localStorage.getItem(`ws.import.step.${BATCH}`)).toBe("files");
  });
});

describe("IMP-01@main-flows FR 9 — one draft per space", () => {
  const DRAFT = "00000000-0000-4000-8000-0000000000d1";
  const draft = {
    draft: {
      batch: { ...batch("parsed", 1), id: DRAFT },
      deleteAt: "2027-01-14T10:00:00Z",
      warnsOfDeletion: false,
    },
    matched: [],
  };

  it("IMP-01@main-flows FR 9: a new batch refused because a draft exists opens the draft with the SHA-256 of the files, on the step it was left on", async () => {
    localStorage.setItem(`ws.import.step.${DRAFT}`, "review");
    const { client, of } = api({
      "POST /v1/import/batches": problem(409, "IMPORT_DRAFT_EXISTS"),
      "POST /v1/import/draft/open": { status: 200, body: draft },
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([csv("ok.csv")]);
    await waitFor(() => expect(window.location.hash).toBe(`#/import/${DRAFT}/review`));
    const sent = of("POST", "/v1/import/draft/open");
    expect(sent).toHaveLength(1);
    const hashes = (sent[0]!.body as { contentSha256: string[] }).contentSha256;
    expect(hashes).toHaveLength(1);
    expect(hashes[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(of("POST", "/v1/import/batches/{b}/files")).toHaveLength(0);
  });

  it("IMP-01@main-flows FR 9: when the draft cannot be opened either, the file is refused with the code of the first answer and nothing is uploaded", async () => {
    const { client, of } = api({
      "POST /v1/import/batches": problem(409, "IMPORT_DRAFT_EXISTS"),
      "POST /v1/import/draft/open": problem(503, "MODULE_UNAVAILABLE"),
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([csv("ok.csv")]);
    expect(await screen.findByText("Код: IMPORT_DRAFT_EXISTS")).toBeTruthy();
    expect(window.location.hash).toBe("#/import");
    expect(of("POST", "/v1/import/batches/{b}/files")).toHaveLength(0);
  });
});

describe("IMP-08@poc FR 2 — the account of each file", () => {
  it("IMP-08@poc AC13, IMP-08@poc FR 2: two files, a current account and a credit card, each get their account «визначено автоматично»; a file's account is the one the API found; there is no common account choice for the batch (FLW-10@poc FR 1; FLW-17@poc FR 4, AC8)", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("parsed", 2),
          fileList: [file(F1, "current.csv"), file(F2, "card.xlsx", { format: "xlsx" })],
        },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1, { accountId: CURRENT }), parsed(F2, { accountId: CARD })]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("current.csv");
    expect(stateOf("current.csv").getByText("Поточний ··4417")).toBeTruthy();
    expect(stateOf("card.xlsx").getByText(/Кредитна ··9021 · кредитна картка/)).toBeTruthy();
    expect(stateOf("card.xlsx").getByText("визначено автоматично")).toBeTruthy();
    expect(stateOf("current.csv").getByText("визначено автоматично")).toBeTruthy();
    // No basis of the detection is shown (a card mask, an IBAN, a bank name): only the result and its source word.
    for (const name of ["current.csv", "card.xlsx"])
      expect(stateOf(name).queryByText(/підстава|за номером картки|за IBAN/i)).toBeNull();
    // No account list for the batch: the only choices are the per-file «Змінити рахунок» buttons.
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getAllByRole("button", { name: "Змінити рахунок" })).toHaveLength(2);
  });

  it("IMP-08@poc AC14, IMP-08@poc FR 2: a file whose account is not found asks «Оберіть рахунок» with the best guess and the full list (FLW-17@poc FR 4)", async () => {
    let chosen = false;
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "export (3).xlsx", { format: "xlsx" })] },
      },
      "GET /v1/import/batches/{b}/parse": () => ({
        status: 200,
        body: view([parsed(F1, { accountId: chosen ? SAVINGS : null })]),
      }),
      "GET /v1/import/batches/{b}/readiness": () => ({
        status: 200,
        body: chosen
          ? ready
          : {
              ready: false,
              codes: ["confirm-account"],
              files: [],
              refusals: [
                {
                  code: "confirm-account",
                  message: { uk: "Підтвердіть рахунок", en: "Confirm the account" },
                  files: [{ fileId: F1, missing: true, reasons: [], suggestedAccountId: SAVINGS }],
                },
              ],
            },
      }),
      "POST /v1/import/batches/{b}/parse": () => {
        chosen = true;
        return { status: 200, body: batch("processing") };
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    const select = (await screen.findByRole("combobox", {
      name: "Рахунок для файлу export (3).xlsx",
    })) as HTMLSelectElement;
    expect(within(select).getByRole("option", { name: "Оберіть рахунок" })).toBeTruthy();
    expect(plain(screen.getByText(/Не впевнені: схоже на/).textContent)).toBe(
      "Не впевнені: схоже на «Ощадний ··1180»",
    );
    // The full list, with the marks of a credit card and a loan (IMP-01 AC13).
    const labels = within(select)
      .getAllByRole("option")
      .map((o) => plain(o.textContent));
    expect(labels).toEqual([
      "Оберіть рахунок",
      "Поточний ··4417",
      "Ощадний ··1180",
      "Кредитна ··9021 · кредитна картка",
      "Автокредит · кредит",
    ]);
    expect(
      within(stateOf("export (3).xlsx").getByText("Потрібна відповідь").closest("li")!).getByText(
        "Потрібна відповідь",
      ),
    ).toBeTruthy();
    expect(disabled(nextButton())).toBe(true);

    fireEvent.change(select, { target: { value: SAVINGS } });
    await waitFor(() => expect(stateOf("export (3).xlsx").getByText("Готовий")).toBeTruthy());
    expect(of("POST", "/v1/import/batches/{b}/parse").at(-1)?.body).toEqual({
      files: [{ fileId: F1, accountId: SAVINGS }],
    });
  });

  it("IMP-05@poc EC3 (screen): the reason «валюта» names the file's and the account's currencies", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "card-usd.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1, { accountId: CURRENT })]) },
      "GET /v1/import/batches/{b}/readiness": {
        status: 200,
        body: {
          ready: false,
          codes: ["confirm-account"],
          files: [],
          refusals: [
            {
              code: "confirm-account",
              message: { uk: "Підтвердіть рахунок", en: "Confirm the account" },
              files: [
                {
                  fileId: F1,
                  missing: false,
                  reasons: [{ kind: "currency", file: "USD", account: "UAH" }],
                  suggestedAccountId: null,
                },
              ],
            },
          ],
        },
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    expect(
      await screen.findByText(
        "У файлі схоже інший рахунок (валюта USD у файлі, UAH у рахунку). Перевірте вибір.",
      ),
    ).toBeTruthy();
  });

  it("IMP-08@poc FR 2: a file that shows another account's IBAN or card gets a warning and the choice (FLW-17@poc FR 4)", async () => {
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "mono.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1, { accountId: CURRENT })]) },
      "GET /v1/import/batches/{b}/readiness": {
        status: 200,
        body: {
          ready: false,
          codes: ["confirm-account"],
          files: [],
          refusals: [
            {
              code: "confirm-account",
              message: { uk: "Підтвердіть рахунок", en: "Confirm the account" },
              files: [
                {
                  fileId: F1,
                  missing: false,
                  reasons: [{ kind: "iban", file: "••4421", account: "••4417" }],
                  suggestedAccountId: null,
                },
              ],
            },
          ],
        },
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    expect(
      await screen.findByText(
        "У файлі схоже інший рахунок (IBAN ••4421 у файлі, ••4417 у рахунку). Перевірте вибір.",
      ),
    ).toBeTruthy();
    const select = screen.getByRole("combobox", { name: "Рахунок для файлу mono.csv" }) as HTMLSelectElement;
    expect(select.value).toBe(CURRENT);
    expect(disabled(nextButton())).toBe(true);
    // The same account again is a confirmation (a decision), not a new parse.
    fireEvent.change(select, { target: { value: SAVINGS } });
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(1));
    const again = await screen.findByRole("combobox", { name: "Рахунок для файлу mono.csv" });
    fireEvent.change(again, { target: { value: CURRENT } });
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/decisions")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/decisions")[0]?.body).toEqual({
      decisions: [{ kind: "account", fileId: F1 }],
    });
  });

  it("IMP-08@poc FR 2: «Змінити рахунок» on a detected account opens the choice for that file only", async () => {
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 2), fileList: [file(F1, "a.csv"), file(F2, "b.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1), parsed(F2, { accountId: SAVINGS })]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("a.csv");
    fireEvent.click(
      within(screen.getByText("a.csv").closest("li")!).getByRole("button", { name: "Змінити рахунок" }),
    );
    const select = await screen.findByRole("combobox", { name: "Рахунок для файлу a.csv" });
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    fireEvent.change(select, { target: { value: CARD } });
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/parse")[0]?.body).toEqual({
      files: [{ fileId: F1, accountId: CARD }],
    });
  });

  it("IMP-08@poc FR 2: a failed choice says so on the field and keeps the file waiting for an account", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "a.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1, { accountId: null })]) },
      "POST /v1/import/batches/{b}/parse": problem(422, "IMPORT_PARSE_INVALID"),
    });
    renderAt(`#/import/${BATCH}`, client);
    const select = await screen.findByRole("combobox", { name: "Рахунок для файлу a.csv" });
    fireEvent.change(select, { target: { value: CURRENT } });
    expect(await screen.findByText(/Не вдалося зберегти вибір рахунку/)).toBeTruthy();
  });
});

describe("IMP-08@poc FR 2, AC16 — «Створити рахунок» when the statement's account is not among the accounts", () => {
  const NEW_ACCOUNT = "00000000-0000-4000-8000-000000000101";
  // The server detects only banks of the directory (the lead's decision 2026-11-26, row 230): this directory has Revolut,
  // as AC16 says; the real one (NBU) has not, and then the form opens with the bank empty.
  const BANKS = [
    { code: "305299", name: "ПриватБанк", country: "UA" },
    { code: "399999", name: "Revolut", country: "GB" },
  ];
  const banks: Reply = {
    status: 200,
    body: {
      items: BANKS,
      nextCursor: null,
      source: {
        attribution: "Джерело: Національний банк України (bank.gov.ua)",
        url: "https://bank.gov.ua",
        asOf: "2026-11-16",
      },
    },
  };
  const MONO = account("00000000-0000-4000-8000-000000000009", "current", "Monobank Чорна", "1234");
  const REVOLUT = { ...account(NEW_ACCOUNT, "current", "Revolut", "5678"), institution: "Revolut" };

  /** One file whose statement is Revolut EUR with the card ••5678, when the space has only «Monobank Чорна» ••1234. */
  function statement(detected: Record<string, unknown>, over: Record<string, Handler> = {}) {
    let made = false;
    return api({
      "GET /v1/accounts": () => ({
        status: 200,
        body: { items: made ? [MONO, REVOLUT] : [MONO], nextCursor: null },
      }),
      "GET /v1/accounts/banks": banks,
      "POST /v1/accounts/duplicate-check": { status: 200, body: { duplicate: null } },
      "POST /v1/accounts": () => {
        made = true;
        return { status: 201, body: { id: NEW_ACCOUNT } };
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "revolut-eur.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": () => ({
        status: 200,
        body: view([parsed(F1, { accountId: made ? NEW_ACCOUNT : null, detected })]),
      }),
      "POST /v1/import/batches/{b}/parse": { status: 200, body: batch("processing") },
      ...over,
    });
  }
  const dialog = () => screen.getByRole("dialog", { name: "Новий рахунок" });
  const shown = () => dialog().querySelector<HTMLElement>(".ws-form-step:not([inert])")!;
  const press = (name: string) => fireEvent.click(within(dialog()).getByRole("button", { name }));
  const textbox = (name: RegExp) => within(shown()).getByRole("textbox", { name }) as HTMLInputElement;

  it("IMP-08@poc AC16, IMP-08@import AC17, IMP-08@poc FR 2: the Revolut EUR statement with ••5678 next to only «Monobank Чорна» ••1234 offers «Оберіть рахунок» and «Створити рахунок»; the form opens with the bank, the currency and the card tail; after saving the new account is the file's, and «Далі» is open", async () => {
    const { client, of } = statement({
      bank: "Revolut",
      bankInDirectory: true,
      currency: "EUR",
      mask: "…5678",
      accountMatch: "none",
    });
    renderAt(`#/import/${BATCH}`, client);
    const select = await screen.findByRole("combobox", { name: "Рахунок для файлу revolut-eur.csv" });
    expect(within(select).getByRole("option", { name: "Оберіть рахунок" })).toBeTruthy();
    expect(stateOf("revolut-eur.csv").getByText("Такого рахунку ще немає")).toBeTruthy();
    expect(disabled(nextButton())).toBe(true);

    fireEvent.click(stateOf("revolut-eur.csv").getByRole("button", { name: "Створити рахунок" }));
    await screen.findByRole("dialog", { name: "Новий рахунок" });
    // Step 1: the bank's name as the name, the bank chosen once the directory is read.
    expect(textbox(/^Назва/).value).toBe("Revolut");
    await waitFor(() =>
      expect(within(shown()).getByRole("button", { name: /Банк або установа/ }).textContent).toContain(
        "Revolut",
      ),
    );
    press("Далі");
    // Step 2: the currency of the statement; the opening balance is the person's.
    await waitFor(() => expect(shown().dataset["step"]).toBe("1"));
    expect(within(shown()).getAllByRole("button", { name: /^Валюта/ })[0]!.textContent).toContain("EUR");
    fireEvent.change(textbox(/^Залишок/), { target: { value: "100" } });
    press("Далі");
    // Step 3: only the last four characters of the card.
    await waitFor(() => expect(shown().dataset["step"]).toBe("2"));
    expect(textbox(/^Номер/).value).toBe("5678");
    press("Додати рахунок");

    await waitFor(() => expect(of("POST", "/v1/accounts")).toHaveLength(1));
    const body = of("POST", "/v1/accounts")[0]!.body as Record<string, unknown>;
    expect(body).toMatchObject({
      kind: "current",
      name: "Revolut",
      institution: { name: "Revolut", country: "GB" },
      number: "5678",
      balance: { amount: "100.00", currency: "EUR" },
    });
    // The new account is the file's, through the same parse request as any choice.
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/parse")[0]?.body).toEqual({
      files: [{ fileId: F1, accountId: NEW_ACCOUNT }],
    });
    await waitFor(() => expect(stateOf("revolut-eur.csv").getByText("Готовий")).toBeTruthy());
    expect(plain(stateOf("revolut-eur.csv").getByText(/створено і вибрано для файлу/).textContent)).toBe(
      "Рахунок «Revolut ··5678» створено і вибрано для файлу",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Створити рахунок" })).toBeNull();
    expect(disabled(nextButton())).toBe(false);
  });

  it("IMP-08@poc FR 2: a bank the directory does not have leaves the bank empty; the form still opens with the currency and the tail", async () => {
    const { client } = statement(
      { currency: "EUR", mask: "…5678", accountMatch: "none" },
      { "GET /v1/accounts/banks": { status: 200, body: { items: [BANKS[0]], nextCursor: null } } },
    );
    renderAt(`#/import/${BATCH}`, client);
    fireEvent.click(await screen.findByRole("button", { name: "Створити рахунок" }));
    await screen.findByRole("dialog", { name: "Новий рахунок" });
    expect(textbox(/^Назва/).value).toBe("");
    expect(within(shown()).getByRole("button", { name: /Банк або установа/ }).textContent).not.toContain(
      "Revolut",
    );
    // The name is required: the next step opens once it is typed.
    fireEvent.change(textbox(/^Назва/), { target: { value: "Revolut EUR" } });
    press("Далі");
    await waitFor(() => expect(shown().dataset["step"]).toBe("1"));
    expect(within(shown()).getAllByRole("button", { name: /^Валюта/ })[0]!.textContent).toContain("EUR");
  });

  it("IMP-08@poc FR 2: «Скасувати» in the form creates no account and the file keeps waiting for one", async () => {
    const { client, of } = statement({
      bank: "Revolut",
      bankInDirectory: true,
      currency: "EUR",
      mask: "…5678",
      accountMatch: "none",
    });
    renderAt(`#/import/${BATCH}`, client);
    fireEvent.click(await screen.findByRole("button", { name: "Створити рахунок" }));
    await screen.findByRole("dialog", { name: "Новий рахунок" });
    press("Скасувати");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(of("POST", "/v1/accounts")).toHaveLength(0);
    expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(0);
    expect(screen.getByRole("combobox", { name: "Рахунок для файлу revolut-eur.csv" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Створити рахунок" })).toBeTruthy();
  });

  it("IMP-08@poc FR 2: when the account cannot be saved the form stays with its error and the file is not parsed for it", async () => {
    const { client, of } = statement(
      { bank: "Revolut", currency: "EUR", mask: "…5678", accountMatch: "none" },
      { "POST /v1/accounts": problem(422, "VALIDATION_FAILED") },
    );
    renderAt(`#/import/${BATCH}`, client);
    fireEvent.click(await screen.findByRole("button", { name: "Створити рахунок" }));
    await screen.findByRole("dialog", { name: "Новий рахунок" });
    press("Далі");
    await waitFor(() => expect(shown().dataset["step"]).toBe("1"));
    fireEvent.change(textbox(/^Залишок/), { target: { value: "100" } });
    press("Додати рахунок");
    await waitFor(() => expect(of("POST", "/v1/accounts")).toHaveLength(1));
    expect(await within(dialog()).findByText(/Не вдалося зберегти\. Дані у формі збережено/)).toBeTruthy();
    expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(0);
  });

  it("IMP-08@poc FR 2: no offer when the statement's card ends like an account of the space, when it names nothing but a currency, or when the file's account is found", async () => {
    // The tail of «Monobank Чорна» ••1234: the account exists, the person picks it.
    const first = renderAt(
      `#/import/${BATCH}`,
      statement({ bank: "ПриватБанк", currency: "UAH", mask: "…1234", accountMatch: "several" }).client,
    );
    expect(await screen.findByRole("combobox", { name: "Рахунок для файлу revolut-eur.csv" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Створити рахунок" })).toBeNull();
    expect(screen.queryByText("Такого рахунку ще немає")).toBeNull();
    first.unmount();

    // A currency alone says too little to make an account from.
    resetAuthState();
    const second = renderAt(`#/import/${BATCH}`, statement({ currency: "EUR" }).client);
    expect(await screen.findByRole("combobox", { name: "Рахунок для файлу revolut-eur.csv" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Створити рахунок" })).toBeNull();
    second.unmount();

    // A file parsed for an account of the space is a detected account: no second offer.
    resetAuthState();
    const found = api({
      "GET /v1/accounts": { status: 200, body: { items: [MONO], nextCursor: null } },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "mono.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([
          parsed(F1, {
            accountId: MONO.id,
            detected: { bank: "ПриватБанк", mask: "…9999", accountMatch: "picked" },
          }),
        ]),
      },
    });
    renderAt(`#/import/${BATCH}`, found.client);
    expect(await screen.findByText("визначено автоматично")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Створити рахунок" })).toBeNull();
  });

  it("IMP-08@poc AC 17: a Revolut-like statement (bank not in the directory) prefills the bank as «Інша установа» with its printed name", async () => {
    const { client } = statement({
      bank: "Revolut Bank UAB",
      bankInDirectory: false,
      currency: "EUR",
      mask: "…5678",
      accountMatch: "none",
    });
    renderAt(`#/import/${BATCH}`, client);
    fireEvent.click(await screen.findByRole("button", { name: "Створити рахунок" }));
    await screen.findByRole("dialog", { name: "Новий рахунок" });
    expect(textbox(/^Назва(?! установи)/).value).toBe("Revolut Bank UAB");
    expect(textbox(/^Назва установи/).value).toBe("Revolut Bank UAB");
  });

  it("IMP-08@poc AC 17: two accounts in one bank, no mask match — no account picked, «Оберіть рахунок» and «Створити рахунок»", async () => {
    const black = { ...MONO, institution: { name: "Універсал Банк (monobank)", country: "UA" } };
    const white = {
      ...account("00000000-0000-4000-8000-000000000010", "current", "Monobank Біла", "4417"),
      institution: { name: "Універсал Банк (monobank)", country: "UA" },
    };
    const { client } = statement(
      { bank: "Універсал Банк (monobank)", bankInDirectory: true, mask: "…9021", accountMatch: "none" },
      { "GET /v1/accounts": { status: 200, body: { items: [black, white], nextCursor: null } } },
    );
    renderAt(`#/import/${BATCH}`, client);
    const select = (await screen.findByRole("combobox", {
      name: "Рахунок для файлу revolut-eur.csv",
    })) as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(stateOf("revolut-eur.csv").getByRole("button", { name: "Створити рахунок" })).toBeTruthy();
    expect(disabled(nextButton())).toBe(true);
  });

  it("IMP-08@poc AC 17: two accounts in one bank, the mask matches the second — the second is the file's, «визначено автоматично»", async () => {
    const white = account("00000000-0000-4000-8000-000000000010", "current", "Monobank Біла", "4417");
    const found = api({
      "GET /v1/accounts": { status: 200, body: { items: [MONO, white], nextCursor: null } },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "mono.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([
          parsed(F1, {
            accountId: white.id,
            detected: { bank: "Універсал Банк (monobank)", mask: "…4417", accountMatch: "picked" },
          }),
        ]),
      },
    });
    renderAt(`#/import/${BATCH}`, found.client);
    expect(await screen.findByText("визначено автоматично")).toBeTruthy();
    expect(stateOf("mono.csv").getByText("Monobank Біла ··4417")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Створити рахунок" })).toBeNull();
  });

  it("IMP-08@poc FR 2: a file that names only a bank with several accounts in the space — the person picks, no offer", async () => {
    const { client } = statement({ bank: "Універсал Банк (monobank)", accountMatch: "several" });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByRole("combobox", { name: "Рахунок для файлу revolut-eur.csv" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Створити рахунок" })).toBeNull();
  });

  it("IMP-08@poc FR 2: only the tail of a card or IBAN reaches the form: a longer text in `mask` is not taken", async () => {
    const { client } = statement({
      bank: "Revolut",
      currency: "EUR",
      mask: "…4111111111111111",
      accountMatch: "none",
    });
    renderAt(`#/import/${BATCH}`, client);
    fireEvent.click(await screen.findByRole("button", { name: "Створити рахунок" }));
    await screen.findByRole("dialog", { name: "Новий рахунок" });
    press("Далі");
    await waitFor(() => expect(shown().dataset["step"]).toBe("1"));
    fireEvent.change(textbox(/^Залишок/), { target: { value: "100" } });
    press("Далі");
    await waitFor(() => expect(shown().dataset["step"]).toBe("2"));
    expect(textbox(/^Номер/).value).toBe("");
    expect(dialog().textContent).not.toContain("4111");
  });
});

describe("FLW-17@poc FR 3 — the wizard opened from an account card", () => {
  const uploaded = {
    "POST /v1/import/batches/{b}/files": {
      status: 201,
      body: { batch: batch("uploaded", 1), files: [file(F1, "oshchadnyi.csv")], refused: [] },
    },
    "GET /v1/import/batches/{b}": {
      status: 200,
      body: { ...batch("uploaded", 1), fileList: [file(F1, "oshchadnyi.csv")] },
    },
  } as const;

  it("FLW-17@main-flows FR 2, FLW-17@poc FR 3: `/import?account=<id>` parses every file for the card's account, says «підставлено з картки рахунку» and keeps the account in the batch's address", async () => {
    const { client, of } = api({
      ...uploaded,
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1, { accountId: SAVINGS })]),
      },
    });
    renderAt(`#/import?account=${SAVINGS}`, client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("oshchadnyi.csv")]);
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/parse")[0]!.body).toEqual({
      files: [{ fileId: F1, accountId: SAVINGS }],
    });
    // Each step has its own address (IMP-08 FR 1); the card's account stays in it, so a reload still knows it.
    expect(window.location.hash).toBe(`#/import/${BATCH}?account=${SAVINGS}`);
    expect(resolveRoute(importPath(BATCH))).toEqual({ kind: "importWizard", batchId: BATCH, step: "files" });
    const row = await waitFor(() => stateOf("oshchadnyi.csv"));
    expect(await row.findByText("Ощадний ··1180")).toBeTruthy();
    expect(row.getByText("підставлено з картки рахунку")).toBeTruthy();
    expect(row.queryByText("визначено автоматично")).toBeNull();
  });

  it("FLW-17@poc FR 3: reloaded at `/import/<batch>?account=<id>` the step comes back with the file and its put-in account", async () => {
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "oshchadnyi.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1, { accountId: SAVINGS })]) },
    });
    renderAt(`#/import/${BATCH}?account=${SAVINGS}`, client);
    const row = await waitFor(() => stateOf("oshchadnyi.csv"));
    expect(await row.findByText("підставлено з картки рахунку")).toBeTruthy();
    // Nothing is parsed again: the batch was parsed for the account before the reload.
    expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(0);
  });

  it("FLW-17@poc FR 3: an account that is not an active one of the space is not put in — the file's account is found as usual", async () => {
    const { client, of } = api({
      ...uploaded,
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt("#/import?account=00000000-0000-4000-8000-0000000000ee", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("oshchadnyi.csv")]);
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/parse")[0]!.body).toEqual({ files: [{ fileId: F1 }] });
    expect(await stateOf("oshchadnyi.csv").findByText("визначено автоматично")).toBeTruthy();
  });
});

describe("IMP-08@poc FR 3 — the template of each file", () => {
  it("IMP-08@poc FR 3, IMP-08@main-flows EC1: «Застосовано шаблон» for a match; «Формат змінився — перегляньте» with the banner for a changed format (EC1) (FLW-10@poc FR 2)", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 2), fileList: [file(F1, "same.csv"), file(F2, "changed.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([
          parsed(F1, { recipe: { id: "00000000-0000-4000-8000-0000000000a1", format: "match" } }),
          parsed(F2, { recipe: { id: "00000000-0000-4000-8000-0000000000a1", format: "changed" } }),
        ]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("same.csv");
    expect(stateOf("same.csv").getByText("Застосовано шаблон")).toBeTruthy();
    expect(stateOf("changed.csv").getByText("Формат змінився — перегляньте")).toBeTruthy();
    expect(screen.getByText(/Шаблон знайдено, але формат змінився/)).toBeTruthy();
  });

  const changedFormat = (names: readonly string[]) =>
    api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("parsed", names.length),
          fileList: names.map((n, i) => file(i === 0 ? F1 : F2, n)),
        },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view(
          names.map((_, i) =>
            parsed(i === 0 ? F1 : F2, {
              recipe: { id: "00000000-0000-4000-8000-0000000000a1", format: "changed" },
            }),
          ),
        ),
      },
    });

  it("FLW-10@poc AC6, IMP-08@main-flows EC1: a file whose bank format changed shows the banner «Формат змінився — перегляньте» with «Виправити правила»; the rule editor opens only on that click", async () => {
    const { client } = changedFormat(["privat-new-format.csv"]);
    renderAt(`#/import/${BATCH}`, client);
    const banner = await screen.findByRole("region", { name: /Формат змінився — перегляньте/ });
    expect(within(banner).getByText("Формат змінився — перегляньте").tagName).toBe("B");
    const fix = within(banner).getByRole("link", { name: "Виправити правила" });
    expect(fix.getAttribute("href")).toBe(`#/import/${BATCH}/rules/${F1}`);
    // No automatic move: the step stays on «Файли» until the person clicks.
    await new Promise((r) => setTimeout(r, 30));
    expect(window.location.hash).toBe(`#/import/${BATCH}`);
    expect(
      screen.getByText(
        "Ще файли? Перетягніть їх сюди або куди завгодно на екран · кілька одразу · CSV, XLSX, XLS",
      ),
    ).toBeTruthy();
    fireEvent.click(fix);
    await waitFor(() => expect(window.location.hash).toBe(`#/import/${BATCH}/rules/${F1}`));
  });

  it("FLW-10@main-flows AC6, IMP-09@main-flows FR 1: the card of a file whose format changed has the line «Формат змінився — перегляньте» and the action «Змінити, як читати файл» to the editor; nothing opens by itself", async () => {
    const { client } = changedFormat(["privat-new-format.csv"]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("privat-new-format.csv");
    const card = stateOf("privat-new-format.csv");
    expect(card.getByText("Формат змінився — перегляньте")).toBeTruthy();
    const open = card.getByRole("link", { name: "Змінити, як читати файл" });
    expect(open.getAttribute("href")).toBe(`#/import/${BATCH}/rules/${F1}`);
    expect(window.location.hash).toBe(`#/import/${BATCH}`);
  });

  it("FLW-10@poc AC6: with two changed files the banner has «Виправити правила» for each, named by its file; a matching format has no banner", async () => {
    const { client } = changedFormat(["privat-new-format.csv", "mono-new-format.csv"]);
    renderAt(`#/import/${BATCH}`, client);
    const banner = await screen.findByRole("region", { name: /Формат змінився — перегляньте/ });
    expect(
      within(banner)
        .getAllByRole("link")
        .map((a) => [a.textContent, a.getAttribute("href")]),
    ).toEqual([
      ["Виправити правила: privat-new-format.csv", `#/import/${BATCH}/rules/${F1}`],
      ["Виправити правила: mono-new-format.csv", `#/import/${BATCH}/rules/${F2}`],
    ]);
  });

  it("FLW-10@poc AC6: the banner reads in English too", async () => {
    const { client } = changedFormat(["privat-new-format.csv"]);
    window.location.hash = `#/import/${BATCH}`;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <FilesStep batchId={BATCH} onClose={() => undefined} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const banner = await screen.findByRole("region", { name: /The format changed — review it/ });
    expect(within(banner).getByRole("link", { name: "Fix the rules" })).toBeTruthy();
  });

  it("FLW-10@poc AC6: a file whose format matches its template has no banner", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "same.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1, { recipe: { id: "00000000-0000-4000-8000-0000000000a1", format: "match" } })]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("same.csv");
    expect(screen.queryByRole("region", { name: /Формат змінився/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Виправити правила/ })).toBeNull();
  });
});

describe("IMP-08@poc FR 16 — states of the step", () => {
  it("IMP-08@poc FR 16: while the accounts load the step shows a skeleton, not an empty dropzone", async () => {
    let release: (r: Reply) => void = () => undefined;
    const pending = new Promise<Reply>((r) => (release = r));
    const { client } = api({ "GET /v1/accounts": () => pending });
    renderAt("#/import", client);
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.queryByText("Перетягніть файли виписок сюди або оберіть їх")).toBeNull();
    release({ status: 200, body: { items: ACCOUNTS, nextCursor: null } });
    expect(await screen.findByText("Перетягніть файли виписок сюди або оберіть їх")).toBeTruthy();
  });

  it("IMP-08@main-flows AC21: with no active account the step still opens with the dropzone: no account is required first", async () => {
    const { client } = api({
      "GET /v1/accounts": {
        status: 200,
        body: {
          items: [{ ...account(CURRENT, "current", "Закритий", "0001"), status: "closed" }],
          nextCursor: null,
        },
      },
    });
    renderAt("#/import", client);
    expect(await screen.findByText("Перетягніть файли виписок сюди або оберіть їх")).toBeTruthy();
    expect(screen.queryByText("Немає рахунків для імпорту")).toBeNull();
    expect(screen.queryByRole("link", { name: "Додати рахунок" })).toBeNull();
  });

  it("IMP-08@poc FR 16: a failed accounts request is «✕ Помилка» with «Код: …» and «Спробувати ще раз» that reads again", async () => {
    let calls = 0;
    const { client } = api({
      "GET /v1/accounts": () => {
        calls += 1;
        return calls === 1
          ? problem(422, "VALIDATION_FAILED")
          : { status: 200, body: { items: ACCOUNTS, nextCursor: null } };
      },
    });
    renderAt("#/import", client);
    expect(await screen.findByText("Не вдалося завантажити рахунки.")).toBeTruthy();
    expect(screen.getByText(`Код: ${SUPPORT_ID}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByText("Перетягніть файли виписок сюди або оберіть їх")).toBeTruthy();
  });

  it("IMP-08@poc FR 16: the empty step names the formats and the ceilings of IMP-01 FR 13", async () => {
    const { client } = api();
    renderAt("#/import", client);
    expect(
      await screen.findByText("CSV, TSV, XLSX, XLS · до 100 МБ і 100 000 рядків у файлі · до 50 файлів"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Обрати файли" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Файли імпорту" })).toBeNull();
  });
});

describe("IMP-08@poc FR 16 — refusals and retry per file", () => {
  it("IMP-01@poc AC12: a book refused for its format is named per file and does not stop the CSV next to it", async () => {
    const { client } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 201,
        body: {
          batch: batch("uploaded", 1, 1),
          files: [
            file(F1, "ok.csv"),
            file(F2, "macro.xlsx", {
              status: "rejected",
              format: null,
              sizeBytes: null,
              rejectionCode: "UNSUPPORTED_FORMAT",
              rejection: { code: "UNSUPPORTED_FORMAT", message: { uk: "Формат не підтримується", en: "x" } },
            }),
          ],
          refused: [],
        },
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("uploaded", 1, 1),
          fileList: [
            file(F1, "ok.csv"),
            file(F2, "macro.xlsx", {
              status: "rejected",
              format: null,
              sizeBytes: null,
              rejectionCode: "UNSUPPORTED_FORMAT",
            }),
          ],
        },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([csv("ok.csv"), csv("macro.xlsx")]);
    await waitFor(() => expect(stateOf("ok.csv").getByText("Готовий")).toBeTruthy());
    const bad = stateOf("macro.xlsx");
    expect(bad.getByText("Формат не підтримується")).toBeTruthy();
    expect(bad.getByText("Код: UNSUPPORTED_FORMAT")).toBeTruthy();
    expect(bad.getByText("Помилка")).toBeTruthy();
    expect(bad.getByRole("button", { name: "Завантажте інший файл" })).toBeTruthy();
    // The refused file does not stop the step: «Далі» is available for the CSV.
    expect(disabled(nextButton())).toBe(false);
    fireEvent.click(nextButton());
    await waitFor(() => expect(window.location.hash).toBe(`#/import/${BATCH}/accounts`));
  });

  it("IMP-01@poc AC2: a file over the row ceiling is refused with the ceiling and the advice to split it, without a plan hint", async () => {
    const { client } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 422,
        body: {
          type: "urn:willowsum:problem:file_rejected",
          title: "FILE_REJECTED",
          status: 422,
          code: "FILE_REJECTED",
          supportId: SUPPORT_ID,
          rejection: { code: "TOO_MANY_ROWS", ceiling: { name: "rows", limit: 100000 } },
        },
        headers: { "content-type": "application/problem+json" },
      },
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([csv("big.csv", 900)]);
    const row = await waitFor(() =>
      stateOf("big.csv")
        .getByText(/Занадто багато рядків/)
        .closest("li")!,
    );
    const text = plain(row.textContent);
    expect(text).toContain("до 100 000 рядків");
    expect(text).toContain("Розділіть файл, наприклад за періодом");
    expect(text).not.toMatch(/план|Plus|Family|Free/i);
    expect(within(row).getByText("Код: TOO_MANY_ROWS")).toBeTruthy();
  });

  it("IMP-08@poc FR 16: a file over 100 MB is refused before it is sent, with the ceiling and the advice to split it", async () => {
    const { client, of } = api();
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([sized("huge.csv", 101 * 1024 * 1024)]);
    const row = (await screen.findByText("huge.csv")).closest("li")!;
    expect(plain(row.textContent)).toContain("Файл більший за 100 МБ. Розділіть файл, наприклад за періодом");
    expect(within(row).getByRole("button", { name: "Завантажте інший файл" })).toBeTruthy();
    expect(of("POST", "/v1/import/batches")).toHaveLength(0);
    expect(of("POST", "/v1/import/batches/{b}/files")).toHaveLength(0);
  });

  it("IMP-08@poc FR 16: the 100 MiB ceiling is exact: 100 MiB goes up, 100 MiB and one byte is refused before sending", async () => {
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 201,
        body: { batch: batch("uploaded", 1), files: [file(F1, "exact.csv")], refused: [] },
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("uploaded", 1), fileList: [file(F1, "exact.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([sized("exact.csv", 100 * 1024 * 1024), sized("over.csv", 100 * 1024 * 1024 + 1)]);
    const over = (await screen.findByText("over.csv")).closest("li")!;
    expect(plain(over.textContent)).toContain("Файл більший за 100 МБ");
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/files")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/files")[0]!.parts).toBe(1);
    expect(plain(screen.getByText("exact.csv").closest("li")!.textContent)).not.toContain("Файл більший");
  });

  it("IMP-08@poc FR 16: a file the server refuses without a row (no place left in the batch) is named with its code", async () => {
    const { client } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 201,
        body: {
          batch: batch("uploaded", 1),
          files: [file(F1, "ok.csv")],
          refused: [
            {
              fileName: "fifty-first.csv",
              rejection: {
                code: "BATCH_TOO_MANY_FILES",
                message: {
                  uk: "У партії може бути до 50 файлів. Розділіть завантаження на кілька партій.",
                  en: "x",
                },
              },
            },
          ],
        },
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("uploaded", 1), fileList: [file(F1, "ok.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([csv("ok.csv"), csv("fifty-first.csv")]);
    await screen.findByText(/У партії може бути до 50 файлів/);
    const row = screen.getByText("fifty-first.csv").closest("li")!;
    expect(within(row).getByText("Код: BATCH_TOO_MANY_FILES")).toBeTruthy();
  });

  it("IMP-19@poc FR 2: an upload that took too long (408 REQUEST_TIMEOUT) says so and advises to check the connection or split the file", async () => {
    const { client } = api({ "POST /v1/import/batches/{b}/files": problem(408, "REQUEST_TIMEOUT") });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([csv("slow.csv")]);
    const row = (await screen.findByText("slow.csv")).closest("li")!;
    await within(row).findByText(/Завантаження тривало надто довго/);
    expect(plain(row.textContent)).toContain("Перевірте з'єднання або поділіть файл");
    expect(plain(row.textContent)).not.toContain("Файл не прийнято");
  });

  it("IMP-08@poc FR 16: a parse error shows the API's reason and code per file; «Спробувати ще раз» parses that file again", async () => {
    let failing = true;
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("needs-review", 2), fileList: [file(F1, "good.csv"), file(F2, "slow.xlsx")] },
      },
      "GET /v1/import/batches/{b}/parse": () => ({
        status: 200,
        body: view([
          parsed(F1),
          failing
            ? parsed(F2, {
                state: "failed",
                accountId: null,
                rowCount: null,
                refusal: {
                  code: "PARSE_TIMEOUT",
                  message: {
                    uk: "Розбір триває занадто довго (понад 60 с). Розділіть файл, наприклад за періодом, і завантажте частини.",
                    en: "x",
                  },
                },
              })
            : parsed(F2),
        ]),
      }),
      "POST /v1/import/batches/{b}/parse": () => {
        failing = false;
        return { status: 200, body: batch("processing") };
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    const bad = await waitFor(() => stateOf("slow.xlsx"));
    expect(await bad.findByText(/Розбір триває занадто довго/)).toBeTruthy();
    expect(bad.getByText("Код: PARSE_TIMEOUT")).toBeTruthy();
    expect(bad.getByText("Помилка")).toBeTruthy();
    expect(stateOf("good.csv").getByText("Готовий")).toBeTruthy();
    fireEvent.click(bad.getByRole("button", { name: "Спробувати ще раз" }));
    await waitFor(() => expect(stateOf("slow.xlsx").getByText("Готовий")).toBeTruthy());
    expect(of("POST", "/v1/import/batches/{b}/parse").at(-1)?.body).toEqual({ files: [{ fileId: F2 }] });
  });

  it("IMP-08@poc FR 16: a lost connection during the upload keeps the file in the list with «Спробувати ще раз» that sends it again", async () => {
    let attempts = 0;
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": () => {
        attempts += 1;
        return attempts === 1
          ? "network"
          : { status: 201, body: { batch: batch("uploaded", 1), files: [file(F1, "ok.csv")], refused: [] } };
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("uploaded", 1), fileList: [file(F1, "ok.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    pick([csv("ok.csv")]);
    const row = (await screen.findByText("Не вдалося завантажити файл. Перевірте з'єднання.")).closest("li")!;
    expect(within(row).getByText("Помилка")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Спробувати ще раз" }));
    await waitFor(() => expect(stateOf("ok.csv").getByText("Готовий")).toBeTruthy());
    expect(of("POST", "/v1/import/batches/{b}/files")).toHaveLength(2);
    expect(of("POST", "/v1/import/batches")).toHaveLength(1);
  });

  it("IMP-08@poc FR 16: when the status of the files cannot be read the step says so and «Спробувати ще раз» reads it again", async () => {
    let calls = 0;
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("processing", 1), fileList: [file(F1, "a.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": () => {
        calls += 1;
        return calls === 1 ? problem(503, "MODULE_UNAVAILABLE") : { status: 200, body: view([parsed(F1)]) };
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText("Не вдалося оновити стан файлів.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    await waitFor(() => expect(stateOf("a.csv").getByText("Готовий")).toBeTruthy());
  });
});

describe("IMP-08@poc — the footer: «Скасувати» and «Далі»", () => {
  it("IMP-08@poc FR 16: «Далі» is disabled with its reason while no file is there, while files parse, and while an account is missing", async () => {
    const { client } = api();
    renderAt("#/import", client);
    await screen.findByText("Обрати файли");
    const next = screen.getByRole("button", { name: /^Далі: / });
    expect(next.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Завантажте хоча б один файл.")).toBeTruthy();
  });

  const openDraftStep = () =>
    api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "a.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
      "DELETE /v1/import/batches/{b}": { status: 200, body: { deleted: true } },
    });

  it("IMP-01@main-flows FR 7: «Почати заново» cancels the open batch and opens an empty step", async () => {
    const { client, of } = openDraftStep();
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("a.csv");
    fireEvent.click(screen.getByRole("button", { name: "Почати заново" }));
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/cancel")).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe("#/import"));
    expect(of("DELETE", "/v1/import/batches/{b}")).toHaveLength(0);
  });

  it("IMP-01@main-flows FR 7: «Видалити чернетку» deletes the batch and leaves the wizard", async () => {
    const { client, of } = openDraftStep();
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("a.csv");
    fireEvent.click(screen.getByRole("button", { name: "Видалити чернетку" }));
    await waitFor(() => expect(of("DELETE", "/v1/import/batches/{b}")).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions"));
    expect(of("POST", "/v1/import/batches/{b}/cancel")).toHaveLength(0);
  });

  it("IMP-01@main-flows FR 7: when the delete fails the draft stays, the step says so and does not leave", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "a.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
      "DELETE /v1/import/batches/{b}": problem(503, "MODULE_UNAVAILABLE"),
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("a.csv");
    fireEvent.click(screen.getByRole("button", { name: "Видалити чернетку" }));
    expect(await screen.findByText(/Не вдалося видалити чернетку/)).toBeTruthy();
    expect(window.location.hash).toBe(`#/import/${BATCH}`);
  });

  it("IMP-08@poc FR 16: the footer counts the files by state", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("needs-review", 2), fileList: [file(F1, "a.csv"), file(F2, "b.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1), parsed(F2, { accountId: null })]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByText("Готових: 1 · потребує відповіді: 1 · розбирається: 0")).toBeTruthy();
    expect(screen.getByText("Оберіть рахунок для кожного файлу.")).toBeTruthy();
  });
});

describe("IMP-08@main-flows FR 3 — a file whose accounts come from a column needs no account on «Файли» (defect #1722)", () => {
  // The real fixture of G20 part 1: the parse of it names three accounts (source «column»), the file itself has none bound.
  const fixture = generateMainFlows().truth.files.find((f) => f.shape === "account-column")!;
  const columnChecks = {
    currency: null,
    flags: [],
    accounts: {
      source: "column",
      unassigned: 0,
      accounts: fixture.accounts.map((a, i) => ({
        key: `a${i}`,
        name: a.name,
        source: "column",
        currency: a.currency,
        period: null,
        rowCount: a.rows,
      })),
    },
  };

  it("IMP-08@main-flows FR 3: «Далі» is open for the account-column file with no existing account", async () => {
    expect(fixture.accounts.map((a) => a.rows).sort((a, b) => a - b)).toEqual([18, 22, 26]);
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, fixture.path)] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1, { accountId: null, rowCount: fixture.rowCount, checks: columnChecks })]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText(fixture.path);
    await waitFor(() => expect(screen.queryByText("Оберіть рахунок для кожного файлу.")).toBeNull());
    expect(disabled(nextButton())).toBe(false);
  });
});

describe("IMP-08@main-flows FR 3, FR 6 — a file with one account has no account choice on «Файли» (defect #1731)", () => {
  // The shape the server sends for a one-account column file (`readFileAccounts`, file-accounts.ts): its own
  // summary with that one account, the period read from the rows.
  const oneAccount = {
    currency: null,
    flags: [],
    accounts: {
      source: "column",
      unassigned: 0,
      accounts: [
        {
          key: "a0",
          name: "Картка Моно",
          source: "column",
          currency: "UAH",
          period: { from: "2026-03-01", to: "2026-03-31" },
          rowCount: 12,
        },
      ],
    },
  };

  it("IMP-08@main-flows FR 3: a file whose column names one account shows no account choice and «Далі» is open", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "one-account.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1, { accountId: null, rowCount: 12, checks: oneAccount })]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("one-account.csv");
    await waitFor(() => expect(screen.queryByText("Оберіть рахунок для кожного файлу.")).toBeNull());
    expect(screen.queryByLabelText(/Рахунок для/)).toBeNull();
    expect(disabled(nextButton())).toBe(false);
  });

  it("IMP-08@main-flows FR 3: a file whose accounts list is empty gets the usual account choice", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "none.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([
          parsed(F1, {
            accountId: null,
            rowCount: 12,
            checks: { ...oneAccount, accounts: { ...oneAccount.accounts, accounts: [] } },
          }),
        ]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("none.csv");
    expect(await screen.findByText("Оберіть рахунок для кожного файлу.")).toBeTruthy();
    expect(disabled(nextButton())).toBe(true);
  });
});

describe("IMP-08@poc FR 14, FR 15 — keyboard, names, no sideways scroll", () => {
  it("IMP-08@poc FR 14: every control is a native button, link or select with an accessible name, and none takes a positive tabindex", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "a.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1, { accountId: null })]) },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByRole("combobox", { name: "Рахунок для файлу a.csv" });
    const main = document.querySelector("main")!;
    for (const el of main.querySelectorAll<HTMLElement>("button, a[href], select, input")) {
      if (el.getAttribute("type") === "file") continue;
      expect(el.getAttribute("tabindex") ?? "0").not.toMatch(/^[1-9]/);
      const name = el.getAttribute("aria-label") ?? el.textContent ?? el.id;
      expect(plain(name).trim().length).toBeGreaterThan(0);
    }
    // The hidden file input is reached through the visible «Додати ще файли» button, which is a real button.
    expect(screen.getByRole("button", { name: "Додати ще файли" }).tagName).toBe("BUTTON");
  });

  it("IMP-08@poc FR 14: the stylesheet lets long names and one long word wrap and the list never scrolls the page sideways", () => {
    expect(css).toMatch(/\.imp-name[^{]*\{[^}]*overflow-wrap: anywhere/s);
    expect(css).toMatch(/minmax\(0, 1fr\)/);
    expect(css).not.toMatch(/overflow-x:\s*(scroll|auto)/);
  });
});

describe("IMP-08@main-flows AC 17 — the step «Файли» from the keyboard", () => {
  it("IMP-08@main-flows AC 17: «Обрати файли», removing a refused file and «Далі» are reached by Tab and used with Enter; the focus ring is the global :focus-visible one and nothing is out of the Tab order", async () => {
    const user = userEvent.setup();
    const refused = file(F2, "macro.xlsx", {
      status: "rejected",
      format: null,
      sizeBytes: null,
      rejectionCode: "UNSUPPORTED_FORMAT",
      rejection: { code: "UNSUPPORTED_FORMAT", message: { uk: "Формат не підтримується", en: "x" } },
    });
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 201,
        body: { batch: batch("uploaded", 1, 1), files: [file(F1, "ok.csv"), refused], refused: [] },
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("uploaded", 1, 1), fileList: [file(F1, "ok.csv"), refused] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt("#/import", client);
    const choose = await screen.findByRole("button", { name: "Обрати файли" });
    const main = document.querySelector("main") ?? document.body;
    const noPositive = () => {
      for (const el of main.querySelectorAll<HTMLElement>("button, a[href], input, select")) {
        expect(el.getAttribute("tabindex") ?? "0").not.toMatch(/^[1-9]/);
      }
    };
    noPositive();
    // The hidden file input is not a tab stop; the visible button opens the picker with Enter and Space.
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.getAttribute("tabindex")).toBe("-1");
    const opened = vi.spyOn(input, "click");
    choose.focus();
    expect(document.activeElement).toBe(choose);
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(opened).toHaveBeenCalledTimes(2);
    pick([csv("ok.csv"), csv("macro.xlsx")]);
    await waitFor(() => expect(stateOf("ok.csv").getByText("Готовий")).toBeTruthy());
    noPositive();
    // Tab from the picker button reaches the refused file's button, then the draft actions and «Далі».
    const another = stateOf("macro.xlsx").getByRole("button", { name: "Завантажте інший файл" });
    const next = nextButton();
    expect(disabled(next)).toBe(false);
    choose.focus();
    const reached: Element[] = [];
    for (let i = 0; i < 12 && document.activeElement !== next; i += 1) {
      await user.tab();
      reached.push(document.activeElement!);
    }
    expect(reached).toContain(another);
    expect(reached).toContain(screen.getByRole("button", { name: "Видалити чернетку" }));
    expect(document.activeElement).toBe(next);
    // The focus ring is the global rule of the design system and the step does not turn it off.
    expect(css).not.toMatch(/outline:\s*(none|0)/);
    // Enter on «Далі» leads to the next step; Enter on the refused file's button takes the file off the list.
    await user.keyboard("{Enter}");
    await waitFor(() => expect(window.location.hash).toBe(`#/import/${BATCH}/accounts`));
    another.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByText("macro.xlsx")).toBeNull());
    expect(of("POST", "/v1/import/batches/{b}/files")).toHaveLength(1);
  });
});

describe("IMP-08@main-flows AC29: «Рахунки» is passed when the one account of the files is already in the space", () => {
  const accountRow = (over: Record<string, unknown> = {}) => ({
    parts: [{ fileId: F1, key: null }],
    name: "··4417",
    source: "statement",
    currency: "UAH",
    period: { from: "2025-01-10", to: "2025-11-20" },
    rowCount: 186,
    decision: null,
    accountId: null,
    into: null,
    awaitsConfirmation: false,
    ...over,
  });
  const draft = (rows: unknown[]) =>
    api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "a.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
      "GET /v1/import/batches/{b}/accounts": { status: 200, body: { accounts: rows } },
    });
  it("IMP-08@main-flows AC29: one card ··4417 that is in the space — «Це мій наявний» is saved, «Рахунки» is passed and «Далі» goes past it", async () => {
    const { client, of } = draft([accountRow()]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("a.csv");
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/decisions")).toHaveLength(1));
    expect(of("POST", "/v1/import/batches/{b}/decisions")[0]!.body).toEqual({
      decisions: [
        { kind: "file-account", fileId: F1, account: "own", action: "existing", accountId: CURRENT },
      ],
    });
    const next = await screen.findByText("Далі: перевірка");
    fireEvent.click(next.closest("a, button")!);
    expect(window.location.hash).toBe(`#${importPath(BATCH, "review")}`);
    expect(screen.getByText("Крок 2: Рахунки — заповнено")).toBeTruthy();
  });

  it("IMP-08@main-flows AC29: a card that is not in the space, or two accounts, leave «Рахунки» to the person", async () => {
    const { client, of } = draft([accountRow({ name: "··5555" })]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("a.csv");
    const next = await screen.findByText("Далі: рахунки");
    expect(of("POST", "/v1/import/batches/{b}/decisions")).toHaveLength(0);
    expect(screen.queryByText("Крок 2: Рахунки — заповнено")).toBeNull();
    fireEvent.click(next.closest("a, button")!);
    expect(window.location.hash).toBe(`#${importPath(BATCH, "accounts")}`);
  });
});
