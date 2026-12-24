import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { problem, renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { POLLING } from "./useImportStep.ts";

/**
 * IMP-01@main-flows FR 11, AC6: a reopened draft asks for a parse of the accepted files that were never read, and of
 * those only; on a fake API as imp01-remove-file.test.tsx has it. Synthetic files only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000002";
const CARD = "00000000-0000-4000-8000-000000000003";
const LOAN = "00000000-0000-4000-8000-000000000004";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";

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

/** What the server shows of an accepted file with no parse at all: `pending`, and no engine has touched it. */
const unread = (fileId: string) =>
  parsed(fileId, { state: "pending", rowCount: null, accountId: null, engineVersion: "" });
const PARSE = "/v1/import/batches/{b}/parse";
const ERROR = /Не вдалося оновити стан файлів/;

/** A parsed draft of `a.csv` (read) and `b.csv`; `started` turns true when the server takes a parse request. */
function draft(
  second: (started: boolean) => unknown,
  start: Reply = { status: 200, body: batch("processing") },
) {
  let started = false;
  return api({
    "GET /v1/import/batches/{b}": {
      status: 200,
      body: { ...batch("parsed", 2), fileList: [file(F1, "a.csv"), file(F2, "b.csv")] },
    },
    [`POST ${PARSE}`]: () => {
      started = start !== "network" && start.status === 200;
      return start;
    },
    [`GET ${PARSE}`]: () => ({
      status: 200,
      body: view(
        [parsed(F1), second(started)],
        (second(started) as { state: string }).state === "pending" ? 1 : 0,
      ),
    }),
  });
}

const open = (server: ReturnType<typeof api>) => renderAt(`#/import/${BATCH}`, server.client);

/** Longer than several polls (`POLLING.ms` is 5). */
const settle = () => new Promise((r) => setTimeout(r, 60));

describe("IMP-01@main-flows FR 11, AC6: a reopened draft and a file that was never read", () => {
  it("IMP-01@main-flows AC6: asks for exactly that file and finishes", async () => {
    const server = draft((started) => (started ? parsed(F2) : unread(F2)));
    open(server);
    await waitFor(() => expect(server.of("POST", PARSE)).toHaveLength(1));
    expect(server.of("POST", PARSE)[0]!.body).toEqual({ files: [{ fileId: F2 }] });
    await waitFor(() => expect(stateOf("b.csv").queryByText(/186/)).not.toBeNull());
    const reads = server.of("GET", PARSE).length;
    await settle();
    expect(server.of("GET", PARSE)).toHaveLength(reads);
    expect(screen.queryByText(ERROR)).toBeNull();
  });

  it("IMP-01@main-flows FR 11: with every file read, or being read, asks for nothing", async () => {
    let reads = 0;
    const server = draft(() => (++reads < 3 ? parsed(F2, { state: "pending" }) : parsed(F2)));
    open(server);
    await waitFor(() => expect(stateOf("b.csv").queryByText(/186/)).not.toBeNull());
    await settle();
    expect(server.of("POST", PARSE)).toHaveLength(0);
  });

  for (const [name, start] of [
    ["refused", problem(409, "BATCH_STATE")],
    ["lost", "network" as const],
  ] as const) {
    it(`IMP-01@main-flows FR 11: a ${name} start shows the step's error and stops waiting; a retry asks again`, async () => {
      const server = draft(() => unread(F2), start);
      open(server);
      expect(await screen.findByText(ERROR)).toBeTruthy();
      expect(stateOf("a.csv").getByText(/186/)).toBeTruthy();
      const reads = server.of("GET", PARSE).length;
      await settle();
      expect(server.of("GET", PARSE)).toHaveLength(reads);
      fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
      await waitFor(() => expect(server.of("POST", PARSE)).toHaveLength(2));
      expect(await screen.findByText(ERROR)).toBeTruthy();
    });
  }

  it("IMP-01@main-flows FR 11: a file whose start failed does not keep a later upload's poll waiting", async () => {
    const F4 = "00000000-0000-4000-8000-0000000000f4";
    let uploaded = false;
    let posts = 0;
    const server = api({
      "GET /v1/import/batches/{b}": () => ({
        status: 200,
        body: {
          ...batch("parsed", 2),
          fileList: [file(F1, "a.csv"), file(F2, "b.csv"), ...(uploaded ? [file(F4, "d.csv")] : [])],
        },
      }),
      "POST /v1/import/batches/{b}/files": () => {
        uploaded = true;
        return { status: 201, body: { batch: batch("parsed", 3), files: [file(F4, "d.csv")], refused: [] } };
      },
      [`POST ${PARSE}`]: () => (++posts === 1 ? "network" : { status: 200, body: batch("processing") }),
      [`GET ${PARSE}`]: () => ({
        status: 200,
        body: view([parsed(F1), unread(F2), ...(uploaded ? [parsed(F4)] : [])], 1),
      }),
    });
    open(server);
    expect(await screen.findByText(ERROR)).toBeTruthy();
    pick([csv("d.csv")]);
    await waitFor(() => expect(stateOf("d.csv").queryByText(/186/)).not.toBeNull());
    const reads = server.of("GET", PARSE).length;
    await settle();
    expect(server.of("GET", PARSE)).toHaveLength(reads);
    expect(screen.getByText(ERROR)).toBeTruthy();
  });
});
