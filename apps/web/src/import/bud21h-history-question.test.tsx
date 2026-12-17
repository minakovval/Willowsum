import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { POLLING } from "./useImportStep.ts";

/**
 * BUD-21@poc h) (wave 2, row 240) — the question of the import wizard about a history file, S-170 with S-300 (canvas
 * PocMoneyImport1History and its «Тексти» board), on `GET …/parse` (`historyFile`), `POST …/parse` (`asStatement`) and
 * `POST …/files/{fileId}/history-file` (BUD-21 FR 2, AC 2; IMP-08 FR 17). Synthetic accounts and files only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const HISTORY_BATCH = "00000000-0000-4000-8000-0000000000b2";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const F3 = "00000000-0000-4000-8000-0000000000f3";

const ACCOUNTS = [
  {
    id: CURRENT,
    kind: "current",
    group: "cash",
    name: "Поточний",
    institution: null,
    number: { last4: "4417", masked: "••4417" },
    status: "active",
    closedOn: null,
    source: "manual",
    updatedOn: "2026-11-02",
    favourite: false,
    inProfileCurrency: null,
    currencies: [],
    creditCard: null,
    loan: null,
  },
];
const batch = (state = "parsed", accepted = 0) => ({
  id: BATCH,
  name: null,
  state,
  version: 1,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  files: { accepted, rejected: 0 },
});
const file = (id: string, fileName: string, sizeBytes = 214_000) => ({
  id,
  position: 1,
  fileName,
  status: "accepted",
  format: "csv",
  sizeBytes,
  rejectionCode: null,
  createdAt: "2026-11-02T10:00:00Z",
  rejection: null,
});
const COLUMNS = [
  { column: 4, role: "category" },
  { column: 5, role: "subcategory" },
];
const parsed = (fileId: string, history: { looksLikeHistory: boolean; asStatement?: boolean } | null) => ({
  fileId,
  position: 1,
  state: "parsed",
  refusal: null,
  recipe: null,
  accountId: CURRENT,
  engineVersion: "1",
  rowCount: 600,
  checks: null,
  history: null,
  previousFileId: null,
  ...(history
    ? {
        historyFile: {
          looksLikeHistory: history.looksLikeHistory,
          columns: history.looksLikeHistory ? COLUMNS : [],
          asStatement: history.asStatement ?? false,
        },
      }
    : {}),
});

type Handler = Reply | ((call: Sent) => Reply | Promise<Reply>);
interface Sent {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

function api(files: Record<string, string>, parses: () => unknown[], over: Record<string, Handler> = {}) {
  const sent: Sent[] = [];
  let left = Object.entries(files);
  const handlers: Record<string, Handler> = {
    "GET /v1/accounts": { status: 200, body: { items: ACCOUNTS, nextCursor: null } },
    "GET /v1/import/batches/{b}": () => ({
      status: 200,
      body: { ...batch("parsed", left.length), fileList: left.map(([id, name]) => file(id, name)) },
    }),
    "POST /v1/import/batches/{b}/parse": { status: 200, body: batch("processing") },
    "GET /v1/import/batches/{b}/parse": () => ({
      status: 200,
      body: {
        batch: batch(),
        progress: { pending: 0, parsed: left.length, failed: 0 },
        files: parses().filter((p) => left.some(([id]) => id === (p as { fileId: string }).fileId)),
      },
    }),
    "GET /v1/import/batches/{b}/readiness": {
      status: 200,
      body: { ready: true, refusals: [], codes: [], files: [] },
    },
    "POST /v1/import/batches/{b}/files/{f}/history-file": (call) => {
      const id = call.path.split("/")[6] ?? "";
      const name = files[id] ?? "";
      left = left.filter(([x]) => x !== id);
      return {
        status: 201,
        body: {
          batch: {
            id: HISTORY_BATCH,
            fileName: name,
            format: "xlsx",
            sizeBytes: 612_000,
            state: "processing",
            version: 1,
            createdAt: "2026-11-02T10:00:00Z",
            lastActionAt: "2026-11-02T10:00:00Z",
            deleteAfter: "2026-12-02T10:00:00Z",
            confirmedAt: null,
          },
          existing: false,
          parseId: "00000000-0000-4000-8000-0000000000d1",
          statement: batch("parsed", left.length),
        },
      };
    },
    "POST /v1/import/batches/{b}/cancel": { status: 200, body: batch("cancelled") },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const path = url.pathname.replace(BATCH, "{b}").replace(/\/files\/[0-9a-f-]{36}\//, (m) => m);
    const key = path.replace(/\/files\/[0-9a-f-]{36}\//, "/files/{f}/");
    const text = request.method === "GET" ? "" : await request.text();
    const call: Sent = {
      method: request.method,
      path,
      body: text ? (JSON.parse(text) as unknown) : undefined,
    };
    sent.push(call);
    const handler = handlers[`${call.method} ${key}`];
    const reply = typeof handler === "function" ? await handler(call) : handler;
    if (reply === undefined) return new Response(null, { status: 599 });
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return {
    client: createAuthClient(fetchImpl as typeof fetch),
    sent,
    of: (method: string, suffix: string) =>
      sent.filter((s) => s.method === method && s.path.endsWith(suffix)),
  };
}

const nextButton = () => screen.getByText(/^Далі: /).closest("a, button") as HTMLElement;
const rowOf = (name: string) => within(screen.getByText(name, { selector: "b" }).closest("li")!);

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});

const TWO = { [F1]: "mono-oct-2026.csv", [F2]: "istoriya-2025.xlsx" };

describe("BUD-21@poc h) — the question about a history file", () => {
  it("BUD-21@poc AC2: a file that looks like a history file gets «це історія з розбором» and the choice of both ways; «Далі» waits for the answer", async () => {
    const { client } = api(TWO, () => [
      parsed(F1, { looksLikeHistory: false }),
      parsed(F2, { looksLikeHistory: true }),
    ]);
    renderAt(`#/import/${BATCH}`, client);
    const dialog = await screen.findByRole("dialog", { name: "Схоже, це історія з розбором" });
    expect(
      within(dialog).getByText(/У файлі istoriya-2025\.xlsx є колонка категорії або позначки переказу/),
    ).toBeTruthy();
    expect(within(dialog).getByRole("radio", { name: /Вивести правила категорій/ })).toBeTruthy();
    expect(within(dialog).getByRole("radio", { name: /Імпортувати як виписку/ })).toBeTruthy();
    expect(within(dialog).getByText("Файл 1 з 1")).toBeTruthy();
    // Nothing is chosen for the person: «Продовжити» is inactive until they choose.
    expect(within(dialog).getByRole("button", { name: "Продовжити" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(rowOf("istoriya-2025.xlsx").getByText("Потрібна відповідь")).toBeTruthy();
    expect(nextButton().getAttribute("aria-disabled")).toBe("true");
  });

  it("BUD-21@poc AC2: a file that does not look like history gets no question", async () => {
    const { client } = api({ [F1]: "mono-oct-2026.csv" }, () => [parsed(F1, { looksLikeHistory: false })]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("Готовий");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(nextButton().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("BUD-21@poc AC2: «вивести правила» moves the file into its own batch from the server's copy; the file stays a row with the way to its check; nothing is imported", async () => {
    const { client, sent, of } = api(TWO, () => [
      parsed(F1, { looksLikeHistory: false }),
      parsed(F2, { looksLikeHistory: true }),
    ]);
    renderAt(`#/import/${BATCH}`, client);
    const dialog = await screen.findByRole("dialog", { name: "Схоже, це історія з розбором" });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Вивести правила категорій/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Продовжити" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(of("POST", `/files/${F2}/history-file`)).toHaveLength(1);
    // The bytes do not go up again and no decision, apply or parse of the history file is sent.
    expect(sent.filter((s) => s.method === "POST" && s.path.endsWith("/files"))).toHaveLength(0);
    expect(sent.some((s) => s.path.endsWith("/apply"))).toBe(false);
    const row = rowOf("istoriya-2025.xlsx");
    expect(row.getByText("Файл історії · окрема партія")).toBeTruthy();
    expect(
      row.getByText("Не входить у цю виписку. Правила виводяться після перевірки розпізнавання."),
    ).toBeTruthy();
    expect(row.getByRole("link", { name: "Відкрити перевірку розпізнавання" }).getAttribute("href")).toBe(
      `#/money/transactions/rules/history/${HISTORY_BATCH}`,
    );
    // The rest of the batch goes on.
    expect(nextButton().getAttribute("aria-disabled")).not.toBe("true");
    expect(screen.getByText(/Готових: 1/)).toBeTruthy();
  });

  it("IMP-08@poc FR 17: «імпортувати як виписку» parses the file again with `asStatement` and keeps it in the batch", async () => {
    let asStatement = false;
    const { client, of } = api(
      { [F2]: "istoriya-2025.xlsx" },
      () => [parsed(F2, { looksLikeHistory: true, asStatement })],
      {
        "POST /v1/import/batches/{b}/parse": (call) => {
          asStatement = (call.body as { files: { asStatement?: boolean }[] }).files[0]?.asStatement === true;
          return { status: 200, body: batch("processing") };
        },
      },
    );
    renderAt(`#/import/${BATCH}`, client);
    const dialog = await screen.findByRole("dialog", { name: "Схоже, це історія з розбором" });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Імпортувати як виписку/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Продовжити" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(of("POST", "/parse").at(-1)?.body).toEqual({
      files: [{ fileId: F2, accountId: CURRENT, asStatement: true }],
    });
    expect(of("POST", "/history-file")).toHaveLength(0);
    expect(rowOf("istoriya-2025.xlsx").getByText("Імпортується як виписка")).toBeTruthy();
    expect(nextButton().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("BUD-21@poc FR 2: the question is asked for each such file apart, «Файл 1 з 2», then «Файл 2 з 2»", async () => {
    const files = { [F1]: "istoriya-2025.xlsx", [F2]: "export-history.csv", [F3]: "mono-oct-2026.csv" };
    const { client, of } = api(files, () => [
      parsed(F1, { looksLikeHistory: true }),
      parsed(F2, { looksLikeHistory: true }),
      parsed(F3, { looksLikeHistory: false }),
    ]);
    renderAt(`#/import/${BATCH}`, client);
    let dialog = await screen.findByRole("dialog", { name: "Схоже, це історія з розбором" });
    expect(within(dialog).getByText("Файл 1 з 2")).toBeTruthy();
    expect(within(dialog).getByText(/istoriya-2025\.xlsx/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("radio", { name: /Вивести правила категорій/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Продовжити" }));
    await waitFor(() => expect(screen.getByText("Файл 2 з 2")).toBeTruthy());
    dialog = screen.getByRole("dialog", { name: "Схоже, це історія з розбором" });
    expect(within(dialog).getByText(/export-history\.csv/)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Продовжити" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(of("POST", "/history-file")).toHaveLength(1);
  });

  it("BUD-21@poc FR 2: «Скасувати» leaves the file unanswered: the row asks again and «Далі» stays inactive", async () => {
    const { client, sent } = api({ [F2]: "istoriya-2025.xlsx" }, () => [
      parsed(F2, { looksLikeHistory: true }),
    ]);
    renderAt(`#/import/${BATCH}`, client);
    const dialog = await screen.findByRole("dialog", { name: "Схоже, це історія з розбором" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent.some((s) => s.path.endsWith("/history-file"))).toBe(false);
    expect(nextButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(rowOf("istoriya-2025.xlsx").getByRole("button", { name: "Відповісти" }));
    expect(await screen.findByRole("dialog", { name: "Схоже, це історія з розбором" })).toBeTruthy();
  });

  it("BUD-21@poc FR 2: a failed move keeps the question open with «Помилка» and the file in the batch", async () => {
    const { client } = api({ [F2]: "istoriya-2025.xlsx" }, () => [parsed(F2, { looksLikeHistory: true })], {
      "POST /v1/import/batches/{b}/files/{f}/history-file": problem(409, "BATCH_STATE_CONFLICT"),
    });
    renderAt(`#/import/${BATCH}`, client);
    const dialog = await screen.findByRole("dialog", { name: "Схоже, це історія з розбором" });
    fireEvent.click(within(dialog).getByRole("radio", { name: /Вивести правила категорій/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Продовжити" }));
    expect(
      await within(dialog).findByText(/Помилка\. Не вдалося зберегти відповідь про файл istoriya-2025\.xlsx/),
    ).toBeTruthy();
    expect(rowOf("istoriya-2025.xlsx").getByText("Потрібна відповідь")).toBeTruthy();
  });

  it("IMP-08@poc FR 17: a file already imported as a statement is not asked about again after a reload", async () => {
    const { client } = api({ [F2]: "istoriya-2025.xlsx" }, () => [
      parsed(F2, { looksLikeHistory: true, asStatement: true }),
    ]);
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("Імпортується як виписка");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
