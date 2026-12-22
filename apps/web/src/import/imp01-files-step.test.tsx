import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { problem, renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { POLLING } from "./useImportStep.ts";

/**
 * The step «Файли» (IMP-01@main-flows FR 7, FR 11, AC7, AC8): the look of a file read again, the total bar, and the
 * confirmation of «Почати заново» and «Видалити чернетку»; on a fake API as imp01-one-file-retry.test.tsx has it.
 * Synthetic files only.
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

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
});

const F3 = "00000000-0000-4000-8000-0000000000f3";
const PARSE = "/v1/import/batches/{b}/parse";
const CANCEL = "POST /v1/import/batches/{b}/cancel";
const DELETE = "DELETE /v1/import/batches/{b}";
const categoriesOf = (id: string) => `GET /v1/import/batches/{b}/files/${id}/categories`;

const failed = (fileId: string) =>
  parsed(fileId, {
    state: "failed",
    rowCount: null,
    accountId: null,
    refusal: { code: "CORRUPTED", message: { uk: "Не вийшло", en: "Failed" } },
  });
const pending = (fileId: string) => parsed(fileId, { state: "pending", rowCount: null, accountId: null });

const NAMES: Record<string, string> = { [F1]: "a.csv", [F2]: "b.csv", [F3]: "c.csv" };

/** A parsed draft of the files given by their parse; `reread` answers for `c.csv` after its retry. */
function draft(
  parses: (retried: boolean) => ReturnType<typeof parsed>[],
  over: Record<string, Handler> = {},
) {
  let retried = false;
  const files = parses(false).map((p) => file(p.fileId, NAMES[p.fileId] ?? "d.csv"));
  return api({
    "GET /v1/import/batches/{b}": {
      status: 200,
      body: { ...batch("parsed", files.length), fileList: files },
    },
    [`POST ${PARSE}`]: () => {
      retried = true;
      return { status: 200, body: batch("processing") };
    },
    [`GET ${PARSE}`]: () => {
      const now = parses(retried);
      return { status: 200, body: view(now, now.filter((p) => p.state === "pending").length) };
    },
    ...over,
  });
}

const open = (server: ReturnType<typeof api>) => renderAt(`#/import/${BATCH}`, server.client);
const rowOf = (name: string) => screen.getByText(name, { selector: ".imp-name" }).closest("li")!;
const totalBar = () => screen.queryByRole("progressbar", { name: "Розібрано файлів" });
const steps = () => screen.getByRole("list", { name: "Кроки імпорту" }).textContent;
const plain = (el: Element) => el.textContent!.replace(/\s+/g, " ");
const off = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true";
const next = () => screen.getByRole("button", { name: /^Далі/ });
const dialog = () => screen.queryByRole("alertdialog");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const inDialog = (name: string) => within(dialog()!).getByRole("button", { name });

describe("IMP-01@main-flows FR 11, AC7: a file read again", () => {
  const hold = (retried: boolean) => [parsed(F1), parsed(F2), retried ? pending(F3) : failed(F3)];

  it("IMP-01@main-flows FR 11, AC7: its row says the state in words beside a ring, with one status that names the file and no bar", async () => {
    open(draft(hold));
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    press("Спробувати ще раз");
    const row = await waitFor(() => {
      const found = rowOf("c.csv");
      expect(within(found).getByText("Розбираємо…")).toBeTruthy();
      return found;
    });
    const status = within(row).getAllByRole("status");
    expect(status).toHaveLength(1);
    expect(status[0]!.textContent).toContain("Розбір файлу c.csv");
    expect(row.querySelector(".imp-busy .ws-spinner")?.getAttribute("aria-hidden")).toBe("true");
    expect(within(row).queryByRole("progressbar")).toBeNull();
    expect(row.querySelector(".ws-progress-track")).toBeNull();
    expect(row.textContent).not.toContain("%");
  });

  it("IMP-01@main-flows FR 11, AC7: only that row changes; the other rows, their nodes and the steps of the header stay", async () => {
    const server = draft(hold, {
      [categoriesOf(F1)]: { status: 200, body: { applicable: true, labels: [] } },
      [categoriesOf(F2)]: { status: 200, body: { applicable: false, labels: [] } },
    });
    open(server);
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    await waitFor(() => expect(steps()).toContain("Категорії"));
    const before = [rowOf("a.csv"), rowOf("b.csv")].map((node) => ({ node, text: node.textContent }));
    const header = steps();
    press("Спробувати ще раз");
    await waitFor(() => expect(within(rowOf("c.csv")).getByText("Розбираємо…")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 60));
    expect([rowOf("a.csv"), rowOf("b.csv")].map((n) => n.textContent)).toEqual(before.map((b) => b.text));
    expect(rowOf("a.csv")).toBe(before[0]!.node);
    expect(rowOf("b.csv")).toBe(before[1]!.node);
    expect(steps()).toBe(header);
    expect(off(next())).toBe(true);
  });

  it("IMP-01@main-flows FR 11, AC7: the total bar counts the files whose parse has ended and goes when none is pending", async () => {
    let done = false;
    const server = draft((retried) => [
      parsed(F1),
      failed(F2),
      !retried ? failed(F3) : done ? parsed(F3) : pending(F3),
    ]);
    open(server);
    await screen.findAllByRole("button", { name: "Спробувати ще раз" });
    expect(totalBar()).toBeNull();
    fireEvent.click(within(rowOf("c.csv")).getByRole("button", { name: "Спробувати ще раз" }));
    const bar = await waitFor(() => totalBar()!);
    expect(bar.getAttribute("aria-valuenow")).toBe("2");
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    expect(plain(bar.closest(".ws-progress")!)).toContain("2 з 3 · лишилось 1");
    done = true;
    await waitFor(() => expect(totalBar()).toBeNull());
    expect(off(next())).toBe(false);
  });

  it("IMP-01@main-flows FR 11, AC7: an upload counts as not done; a file refused at upload is not counted", async () => {
    let answer: (r: Reply) => void = () => undefined;
    const server = draft(() => [parsed(F1)], {
      "POST /v1/import/batches/{b}/files": () => new Promise<Reply>((r) => (answer = r)),
    });
    open(server);
    await screen.findByText("a.csv");
    pick([csv("d.csv"), csv("big.csv", 200 * 1000)]);
    const bar = await waitFor(() => totalBar()!);
    expect(bar.getAttribute("aria-valuenow")).toBe("1");
    expect(bar.getAttribute("aria-valuemax")).toBe("2");
    answer("network");
    await waitFor(() => expect(totalBar()).toBeNull());
  });

  it("IMP-01@main-flows FR 11: one file alone has no total bar", async () => {
    const server = draft((retried) => [retried ? pending(F1) : failed(F1)]);
    open(server);
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    press("Спробувати ще раз");
    await waitFor(() => expect(within(rowOf("a.csv")).getByText("Розбираємо…")).toBeTruthy());
    expect(totalBar()).toBeNull();
  });
});

describe("IMP-01@main-flows FR 7, AC8: «Почати заново» and «Видалити чернетку» ask first", () => {
  const two = () => [parsed(F1), parsed(F2)];
  const KINDS = [
    {
      action: "Почати заново",
      title: "Почати заново?",
      text: "Поточний імпорт буде закрито: a.csv і ще 1 файл і все, що ви вже обрали. У транзакції нічого не записано.",
      busy: "Закриваємо…",
      error: "Помилка: не вдалося закрити імпорт. Спробуйте ще раз.",
      request: CANCEL,
      done: { status: 200, body: batch("cancelled") } as Reply,
      leaves: "#/import",
    },
    {
      action: "Видалити чернетку",
      title: "Видалити чернетку?",
      text: "Буде видалено: a.csv і ще 1 файл і все, що ви вже обрали. У транзакції нічого не записано. Відновити видалене не можна.",
      busy: "Видаляємо…",
      error: "Помилка: не вдалося видалити чернетку. Спробуйте ще раз.",
      request: DELETE,
      done: { status: 200, body: { deleted: true } } as Reply,
      leaves: "#/money/transactions",
    },
  ];
  const sentOf = (server: ReturnType<typeof api>) =>
    server.sent.filter((s) => `${s.method} ${s.path}` === CANCEL || `${s.method} ${s.path}` === DELETE);

  for (const k of KINDS) {
    it(`IMP-01@main-flows FR 7, AC8: «${k.action}» sends nothing before the confirmed press; «Лишити чернетку» keeps everything and returns the focus`, async () => {
      const server = draft(two, { [k.request]: k.done });
      open(server);
      await screen.findByText("a.csv");
      const opener = screen.getByRole("button", { name: k.action });
      opener.focus();
      await userEvent.click(opener);
      expect(plain(dialog()!)).toContain(k.title);
      expect(plain(dialog()!)).toContain(k.text);
      expect(document.activeElement).toBe(inDialog("Лишити чернетку"));
      await userEvent.click(inDialog("Лишити чернетку"));
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(opener);
      expect(sentOf(server)).toHaveLength(0);
      expect(window.location.hash).toBe(`#/import/${BATCH}`);
    });

    it(`IMP-01@main-flows FR 7, AC8: two quick presses of «${k.action}» send one request and the dialog is busy meanwhile`, async () => {
      let answer: (r: Reply) => void = () => undefined;
      const server = draft(two, { [k.request]: () => new Promise<Reply>((r) => (answer = r)) });
      open(server);
      await screen.findByText("a.csv");
      press(k.action);
      const confirm = inDialog(k.action);
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      await waitFor(() => expect(dialog()!.getAttribute("aria-busy")).toBe("true"));
      expect(within(dialog()!).getByText(k.busy)).toBeTruthy();
      await waitFor(() => expect(sentOf(server)).toHaveLength(1));
      answer(k.done);
      await waitFor(() => expect(window.location.hash).toBe(k.leaves));
      expect(sentOf(server)).toHaveLength(1);
    });

    for (const [name, reply] of [
      ["a server error", problem(503, "MODULE_UNAVAILABLE")],
      ["no network", "network" as Reply],
    ] as const) {
      it(`IMP-01@main-flows FR 7, AC8: «${k.action}», ${name}: the dialog stays with an error, the page stays, the next press tries again`, async () => {
        let calls = 0;
        const server = draft(two, { [k.request]: () => (++calls === 1 ? reply : k.done) });
        open(server);
        await screen.findByText("a.csv");
        press(k.action);
        fireEvent.click(inDialog(k.action));
        expect(await within(dialog()!).findByText(k.error)).toBeTruthy();
        expect(window.location.hash).toBe(`#/import/${BATCH}`);
        expect(screen.getByText("a.csv")).toBeTruthy();
        fireEvent.click(inDialog(k.action));
        await waitFor(() => expect(window.location.hash).toBe(k.leaves));
        expect(sentOf(server)).toHaveLength(2);
      });
    }

    it(`IMP-01@main-flows FR 7: «${k.action}» on a draft that is already gone counts as done`, async () => {
      const server = draft(two, { [k.request]: problem(404, "NOT_FOUND") });
      open(server);
      await screen.findByText("a.csv");
      press(k.action);
      fireEvent.click(inDialog(k.action));
      await waitFor(() => expect(window.location.hash).toBe(k.leaves));
    });
  }

  it("IMP-01@main-flows FR 7, AC8: after «Почати заново» the step is empty, the focus is on the main area and the next upload makes a new batch", async () => {
    const server = draft(two);
    open(server);
    await screen.findByText("a.csv");
    await userEvent.click(screen.getByRole("button", { name: "Почати заново" }));
    await userEvent.click(inDialog("Почати заново"));
    await waitFor(() => expect(screen.queryByText("a.csv")).toBeNull());
    expect(dialog()).toBeNull();
    expect(screen.queryByRole("button", { name: "Видалити чернетку" })).toBeNull();
    // The new address moves the focus to the main area (DS-14 item 8): it is not lost on the page.
    await waitFor(() => expect(document.activeElement?.id).toBe("ws-main"));
    pick([csv("next.csv")]);
    await waitFor(() => expect(server.of("POST", "/v1/import/batches")).toHaveLength(1));
  });
});
