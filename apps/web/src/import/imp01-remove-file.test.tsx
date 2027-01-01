import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider, createAuthClient } from "../auth/api.ts";
import { problem, renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { FilesStep } from "./FilesStep.tsx";
import { POLLING } from "./useImportStep.ts";

/**
 * «Прибрати файл» on the step «Файли» (IMP-01@main-flows FR 10, AC5), on a fake API as imp08a-files.test.tsx has it.
 * Synthetic files only.
 */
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

/** Puts files into the picker the way the browser does. */
function pick(files: File[]) {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, { target: { files } });
}

const stateOf = (name: string) => {
  const row = screen.getByText(name).closest("li")!;
  return within(row);
};

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});

const failedParse = (fileId: string, code = "NO_TRANSACTIONS") =>
  parsed(fileId, {
    state: "failed",
    rowCount: null,
    accountId: null,
    refusal: { code, message: { uk: "Не вийшло", en: "Failed" } },
  });

const del = (id: string) => `DELETE /v1/import/batches/{b}/files/${id}`;
const removeName = (name: string) => `Прибрати файл ${name}`;
const removeButton = (name: string) => screen.getByRole("button", { name: removeName(name) });
const announced = () => screen.getByTestId("import-announcement").textContent;

/** A batch read by its address: `a.csv` ready, `b.csv` with no transactions, `c.csv` with another parse refusal. */
function threeFiles(over: Record<string, Handler> = {}) {
  return api({
    "GET /v1/import/batches/{b}": {
      status: 200,
      body: {
        ...batch("parsed", 3),
        fileList: [file(F1, "a.csv"), file(F2, "b.csv"), file(F3, "c.csv")],
      },
    },
    "GET /v1/import/batches/{b}/parse": {
      status: 200,
      body: view([parsed(F1), failedParse(F2), failedParse(F3, "CORRUPTED")]),
    },
    [del(F2)]: { status: 200, body: batch("parsed", 2) },
    [del(F3)]: { status: 200, body: batch("parsed", 2) },
    ...over,
  });
}

async function openThree(over: Record<string, Handler> = {}) {
  const fake = threeFiles(over);
  renderAt(`#/import/${BATCH}`, fake.client);
  await screen.findByRole("button", { name: removeName("c.csv") });
  return fake;
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});

describe("IMP-01@main-flows FR 10, AC5: «Прибрати файл» on the step «Файли»", () => {
  it("IMP-01@main-flows FR 10: a row that was not read has the button named by its file; a ready row has none; a file with no transactions has no retry and no code", async () => {
    await openThree();
    expect(screen.queryByRole("button", { name: removeName("a.csv") })).toBeNull();
    expect(removeButton("b.csv").textContent).toContain("Прибрати файл");
    expect(stateOf("b.csv").queryByRole("button", { name: "Спробувати ще раз" })).toBeNull();
    expect(stateOf("b.csv").queryByText("Код: NO_TRANSACTIONS")).toBeNull();
    expect(stateOf("b.csv").getByText("У файлі немає транзакцій")).toBeTruthy();
    expect(stateOf("c.csv").getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    expect(stateOf("c.csv").getByText("Код: CORRUPTED")).toBeTruthy();
  });

  it("IMP-01@engine FR 2: a refusal that names what the file is shows its text, with no retry and no code", async () => {
    await openThree({
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([parsed(F1), failedParse(F2, "LOAN_SCHEDULE"), failedParse(F3, "CORRUPTED")]),
      },
    });
    expect(stateOf("b.csv").getByText("Не вийшло")).toBeTruthy();
    expect(stateOf("b.csv").queryByRole("button", { name: "Спробувати ще раз" })).toBeNull();
    expect(stateOf("b.csv").queryByText("Код: LOAN_SCHEDULE")).toBeNull();
  });

  it("IMP-01@main-flows AC5: the press sends one removal, takes the row out without reading anything again, announces it and moves the focus on", async () => {
    const { sent, of } = await openThree();
    // The step asks for the ready file's categories in the background: wait for it, or it is counted with the press (#610).
    await waitFor(() => expect(of("GET", `/v1/import/batches/{b}/files/${F1}/categories`)).toHaveLength(1));
    const before = sent.length;
    const button = removeButton("b.csv");
    button.focus();
    await userEvent.click(button);
    await waitFor(() => expect(screen.queryByText("b.csv")).toBeNull());
    expect(sent.slice(before).map((s) => `${s.method} ${s.path}`)).toEqual([del(F2)]);
    expect(of("POST", "/v1/import/batches/{b}/parse")).toHaveLength(0);
    expect(stateOf("a.csv").getByText("Готовий")).toBeTruthy();
    expect(announced()).toBe("Файл b.csv прибрано");
    await waitFor(() => expect(document.activeElement).toBe(removeButton("c.csv")));
    // The last row with the button: the focus goes to the dropzone.
    await userEvent.click(removeButton("c.csv"));
    await waitFor(() => expect(screen.queryByText("c.csv")).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Додати ще файли" })),
    );
  });

  it("IMP-01@main-flows FR 10: a second press while the removal runs sends nothing more", async () => {
    let answer: (reply: Reply) => void = () => undefined;
    const { of } = await openThree({ [del(F2)]: () => new Promise<Reply>((r) => (answer = r)) });
    fireEvent.click(removeButton("b.csv"));
    fireEvent.click(removeButton("b.csv"));
    await waitFor(() => expect(removeButton("b.csv").getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(removeButton("b.csv"));
    expect(of("DELETE", `/v1/import/batches/{b}/files/${F2}`)).toHaveLength(1);
    answer({ status: 200, body: batch("parsed", 2) });
    await waitFor(() => expect(screen.queryByText("b.csv")).toBeNull());
  });

  it.each([
    ["a server error", problem(500, "INTERNAL")],
    ["a state that does not allow it", problem(409, "BATCH_STATE_CONFLICT")],
    ["no network", "network" as Reply],
  ])(
    "IMP-01@main-flows FR 10: %s — the row stays with an alert, and the next press tries again",
    async (_, reply) => {
      const { of } = await openThree({ [del(F2)]: reply });
      await userEvent.click(removeButton("b.csv"));
      expect((await stateOf("b.csv").findByRole("alert")).textContent).toBe(
        "Не вдалося прибрати файл. Спробуйте ще раз.",
      );
      expect(announced()).toBe("");
      await userEvent.click(removeButton("b.csv"));
      await waitFor(() => expect(of("DELETE", `/v1/import/batches/{b}/files/${F2}`)).toHaveLength(2));
    },
  );

  it("IMP-01@main-flows FR 10: a file already gone (another tab) — the batch is read again and the row goes, with no error", async () => {
    let gone = false;
    const left = { ...batch("parsed", 2), fileList: [file(F1, "a.csv"), file(F3, "c.csv")] };
    const all = {
      ...batch("parsed", 3),
      fileList: [file(F1, "a.csv"), file(F2, "b.csv"), file(F3, "c.csv")],
    };
    await openThree({
      "GET /v1/import/batches/{b}": () => ({ status: 200, body: gone ? left : all }),
      [del(F2)]: () => {
        gone = true;
        return problem(404, "NOT_FOUND");
      },
    });
    await userEvent.click(removeButton("b.csv"));
    await waitFor(() => expect(screen.queryByText("b.csv")).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("c.csv")).toBeTruthy();
  });

  it("IMP-01@main-flows FR 10: the whole batch already gone — the step is empty, with no error", async () => {
    let gone = false;
    const all = {
      ...batch("parsed", 3),
      fileList: [file(F1, "a.csv"), file(F2, "b.csv"), file(F3, "c.csv")],
    };
    await openThree({
      "GET /v1/import/batches/{b}": () => (gone ? problem(404, "NOT_FOUND") : { status: 200, body: all }),
      [del(F2)]: () => {
        gone = true;
        return problem(404, "NOT_FOUND");
      },
    });
    await userEvent.click(removeButton("b.csv"));
    await waitFor(() => expect(window.location.hash).toBe("#/import"));
    expect(screen.queryByText("a.csv")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("IMP-01@main-flows AC5: the last file is removed — the draft is closed, the step is empty and the next upload makes a new batch", async () => {
    const { client, of } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "only.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([failedParse(F1)]) },
      [del(F1)]: { status: 200, body: batch("cancelled") },
    });
    renderAt(`#/import/${BATCH}`, client);
    await userEvent.click(await screen.findByRole("button", { name: removeName("only.csv") }));
    await waitFor(() => expect(window.location.hash).toBe("#/import"));
    expect(screen.queryByText("only.csv")).toBeNull();
    expect(screen.getByText("Перетягніть файли виписок сюди або оберіть їх")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Видалити чернетку" })).toBeNull();
    expect(of("POST", "/v1/import/batches")).toHaveLength(0);
    pick([csv("next.csv")]);
    await waitFor(() => expect(of("POST", "/v1/import/batches")).toHaveLength(1));
  });

  it("IMP-01@main-flows FR 10: a refused row of the batch and a file read too little have the button", async () => {
    const { client } = api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("parsed", 1, 1),
          fileList: [
            file(F1, "little.csv"),
            file(F2, "refused.csv", { status: "rejected", rejectionCode: "UNSUPPORTED_FORMAT" }),
          ],
        },
      },
      "GET /v1/import/batches/{b}/parse": {
        status: 200,
        body: view([
          parsed(F1, {
            card: {
              kind: "statement",
              period: null,
              rows: { inTable: 40, parsed: 10 },
              sheets: [],
              encoding: null,
              delimiter: null,
              categoryQuestion: null,
            },
          }),
        ]),
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    expect(await screen.findByRole("button", { name: removeName("little.csv") })).toBeTruthy();
    expect(removeButton("refused.csv")).toBeTruthy();
  });

  it("IMP-01@main-flows FR 10: a row the server does not know goes from the screen only", async () => {
    const { client, sent } = api({ "POST /v1/import/batches": "network" });
    renderAt("#/import", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("offline.csv")]);
    await userEvent.click(await screen.findByRole("button", { name: removeName("offline.csv") }));
    await waitFor(() => expect(screen.queryByText("offline.csv")).toBeNull());
    expect(sent.filter((s) => s.method === "DELETE")).toHaveLength(0);
  });

  it("IMP-01@main-flows FR 10: every file of the upload was refused — removing the last row closes that batch and the next upload makes a new one", async () => {
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": problem(422, "UNSUPPORTED_FORMAT"),
      "GET /v1/import/batches/{b}": { status: 200, body: { ...batch("failed", 0, 1), fileList: [] } },
    });
    renderAt("#/import", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("bad.csv")]);
    await userEvent.click(await screen.findByRole("button", { name: removeName("bad.csv") }));
    await waitFor(() => expect(of("POST", "/v1/import/batches/{b}/cancel")).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe("#/import"));
    pick([csv("next.csv")]);
    await waitFor(() => expect(of("POST", "/v1/import/batches")).toHaveLength(2));
  });

  it("IMP-01@main-flows FR 10: of two files refused in one upload the removed one leaves the draft on the server too", async () => {
    const refused = (id: string, name: string) =>
      file(id, name, { status: "rejected", rejectionCode: "UNSUPPORTED_FORMAT" });
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": {
        status: 422,
        body: {
          type: "urn:willowsum:problem:file_rejected",
          title: "FILE_REJECTED",
          status: 422,
          code: "FILE_REJECTED",
          rejection: { code: "UNSUPPORTED_FORMAT" },
        },
      },
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("failed", 0, 2), fileList: [refused(F1, "bad1.csv"), refused(F2, "bad2.csv")] },
      },
      [del(F1)]: { status: 200, body: batch("failed", 0, 1) },
    });
    renderAt("#/import", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("bad1.csv"), csv("bad2.csv")]);
    await userEvent.click(await screen.findByRole("button", { name: removeName("bad1.csv") }));
    await waitFor(() => expect(screen.queryByText("bad1.csv")).toBeNull());
    expect(of("DELETE", `/v1/import/batches/{b}/files/${F1}`)).toHaveLength(1);
    expect(screen.getAllByText("bad2.csv")).toHaveLength(1);
  });

  it.each([
    ["the batch is not closed", "POST /v1/import/batches/{b}/cancel"],
    ["the batch is not read", "GET /v1/import/batches/{b}"],
  ])(
    "IMP-01@main-flows FR 10: the last refused row, %s — the row stays with an alert",
    async (_, failing) => {
      const { client } = api({
        "POST /v1/import/batches/{b}/files": problem(422, "UNSUPPORTED_FORMAT"),
        "GET /v1/import/batches/{b}": { status: 200, body: { ...batch("failed", 0, 1), fileList: [] } },
        [failing]: problem(500, "INTERNAL"),
      });
      renderAt("#/import", client);
      await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
      pick([csv("bad.csv")]);
      await userEvent.click(await screen.findByRole("button", { name: removeName("bad.csv") }));
      expect(await stateOf("bad.csv").findByRole("alert")).toBeTruthy();
      expect(announced()).toBe("");
    },
  );

  const rejection422 = (code: string): Reply => ({
    status: 422,
    body: {
      type: "urn:willowsum:problem:file_rejected",
      title: "FILE_REJECTED",
      status: 422,
      code: "FILE_REJECTED",
      rejection: { code },
    },
  });
  const refusedRow = (id: string, name: string) =>
    file(id, name, { status: "rejected", rejectionCode: "UNSUPPORTED_FORMAT" });

  it("IMP-01@main-flows FR 10: a file the full batch made no row for stays on the screen", async () => {
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": rejection422("BATCH_TOO_MANY_FILES"),
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "berezen.csv")] },
      },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1)]) },
    });
    renderAt(`#/import/${BATCH}`, client);
    await screen.findByText("berezen.csv");
    pick([csv("zaivyi.csv")]);
    await userEvent.click(await screen.findByRole("button", { name: removeName("zaivyi.csv") }));
    await waitFor(() => expect(screen.queryByText("zaivyi.csv")).toBeNull());
    expect(of("DELETE", `/v1/import/batches/{b}/files/${F1}`)).toHaveLength(0);
  });

  it("IMP-01@main-flows FR 10: refused rows that could not be read are read and removed on the server", async () => {
    let reads = 0;
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": rejection422("UNSUPPORTED_FORMAT"),
      // The read after the upload and the one of the first press fail, the next one works.
      "GET /v1/import/batches/{b}": () =>
        ++reads < 3
          ? problem(500, "INTERNAL")
          : {
              status: 200,
              body: {
                ...batch("failed", 0, 2),
                fileList: [refusedRow(F1, "bad1.csv"), refusedRow(F2, "bad2.csv")],
              },
            },
      [del(F1)]: { status: 200, body: batch("failed", 0, 1) },
    });
    renderAt("#/import", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("bad1.csv"), csv("bad2.csv")]);
    await userEvent.click(await screen.findByRole("button", { name: removeName("bad1.csv") }));
    expect(await stateOf("bad1.csv").findByRole("alert")).toBeTruthy();
    // This press only brings the server's rows: nothing is removed or announced, the focus is on the server's row.
    screen.getByRole("button", { name: removeName("bad1.csv") }).focus();
    await userEvent.click(screen.getByRole("button", { name: removeName("bad1.csv") }));
    await waitFor(() => expect(stateOf("bad1.csv").queryByRole("alert")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(removeButton("bad1.csv")));
    expect(announced()).toBe("");
    expect(screen.getAllByText("bad1.csv")).toHaveLength(1);
    expect(of("DELETE", `/v1/import/batches/{b}/files/${F1}`)).toHaveLength(0);
    await userEvent.click(removeButton("bad1.csv"));
    await waitFor(() => expect(screen.queryByText("bad1.csv")).toBeNull());
    expect(of("DELETE", `/v1/import/batches/{b}/files/${F1}`)).toHaveLength(1);
    expect(screen.getAllByText("bad2.csv")).toHaveLength(1);
  });

  it("IMP-01@main-flows FR 10: a file the server's rows name otherwise is not announced «прибрано» by the press that reads them", async () => {
    let reads = 0;
    const { client, of } = api({
      "POST /v1/import/batches/{b}/files": rejection422("UNSUPPORTED_FORMAT"),
      "GET /v1/import/batches/{b}": () =>
        ++reads < 2
          ? problem(500, "INTERNAL")
          : { status: 200, body: { ...batch("failed", 0, 1), fileList: [refusedRow(F1, "inner.csv")] } },
    });
    renderAt("#/import", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("outer.csv")]);
    await userEvent.click(await screen.findByRole("button", { name: removeName("outer.csv") }));
    expect(await screen.findByText("inner.csv")).toBeTruthy();
    expect(screen.getByText("outer.csv")).toBeTruthy();
    expect(announced()).toBe("");
    expect(of("DELETE", `/v1/import/batches/{b}/files/${F1}`)).toHaveLength(0);
    // The next press takes the row the server does not hold off the screen.
    await userEvent.click(removeButton("outer.csv"));
    await waitFor(() => expect(screen.queryByText("outer.csv")).toBeNull());
    expect(announced()).toBe("Файл outer.csv прибрано");
    expect(screen.getByText("inner.csv")).toBeTruthy();
  });

  it("IMP-01@main-flows FR 10: an upload's file without a row of its name stays on the screen, however many rows the others made", async () => {
    const { client } = api({
      "POST /v1/import/batches/{b}/files": rejection422("UNSUPPORTED_FORMAT"),
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: {
          ...batch("failed", 0, 2),
          fileList: [refusedRow(F1, "one.csv"), refusedRow(F2, "two.csv")],
        },
      },
    });
    renderAt("#/import", client);
    await screen.findByText("Перетягніть файли виписок сюди або оберіть їх");
    pick([csv("pack.zip"), csv("late.csv")]);
    expect(await screen.findByText("one.csv")).toBeTruthy();
    expect(screen.getByText("late.csv")).toBeTruthy();
    expect(screen.getByText("pack.zip")).toBeTruthy();
  });

  it("IMP-01@main-flows FR 10: a file already gone, the batch not read — the row stays with an alert", async () => {
    let gone = false;
    const list = [file(F1, "berezen.csv"), file(F2, "kviten.csv")];
    const { client } = api({
      "GET /v1/import/batches/{b}": () =>
        gone ? problem(500, "INTERNAL") : { status: 200, body: { ...batch("parsed", 2), fileList: list } },
      "GET /v1/import/batches/{b}/parse": { status: 200, body: view([parsed(F1), failedParse(F2)]) },
      [del(F2)]: () => {
        gone = true;
        return problem(404, "NOT_FOUND");
      },
    });
    renderAt(`#/import/${BATCH}`, client);
    await userEvent.click(await screen.findByRole("button", { name: removeName("kviten.csv") }));
    expect(await stateOf("kviten.csv").findByRole("alert")).toBeTruthy();
    expect(announced()).toBe("");
  });

  it("IMP-01@main-flows FR 10: the button and its messages read in English too", async () => {
    const { client } = threeFiles({ [del(F2)]: problem(500, "INTERNAL") });
    window.location.hash = `#/import/${BATCH}`;
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <FilesStep batchId={BATCH} onClose={() => undefined} />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Remove file b.csv" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Could not remove the file. Try again.");
  });
});
