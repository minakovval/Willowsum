import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { problem, renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import { resetNavigationSession } from "../routing/session.ts";
import { POLLING } from "./useImportStep.ts";

/**
 * The step «Файли» (IMP-01@main-flows FR 7, FR 11, AC7, AC8): the look of a file read again, the bar in its row, and the
 * confirmation of «Почати заново» and «Видалити чернетку»; on a fake API as imp01-one-file-retry.test.tsx has it.
 * Synthetic files only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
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
    const path = url.pathname.replace(BATCH, "{b}").replace(OTHER, "{b}");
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
const steps = () => screen.getByRole("list", { name: "Кроки імпорту" }).textContent;
const plain = (el: Element) => el.textContent!.replace(/\s+/g, " ");
const off = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true";
const next = () => screen.getByRole("button", { name: /^Далі/ });
const dialog = () => screen.queryByRole("alertdialog");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const inDialog = (name: string) => within(dialog()!).getByRole("button", { name });

describe("IMP-01@main-flows FR 11, AC7: a file read again", () => {
  const hold = (retried: boolean) => [parsed(F1), parsed(F2), retried ? pending(F3) : failed(F3)];

  /** The bar of a row in work: moving, of no known length, named by the file. */
  const barOf = (row: HTMLElement, name: string) => {
    const bar = within(row).getByRole("progressbar", { name });
    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    expect(bar.className).toContain("imp-bar");
    expect(row.querySelector(".ws-spinner")).toBeNull();
    expect(row.textContent).not.toContain("%");
    const status = within(row).getAllByRole("status");
    expect(status).toHaveLength(1);
    expect(status[0]!.textContent).toContain(name);
  };

  it("IMP-01@main-flows FR 11, AC7: its row has a moving bar with no value and the state in words, and there is no bar above the list", async () => {
    open(draft(hold));
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    press("Спробувати ще раз");
    const row = await waitFor(() => {
      const found = rowOf("c.csv");
      expect(within(found).getByText("Розбираємо…")).toBeTruthy();
      return found;
    });
    barOf(row, "Розбір файлу c.csv");
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
  });

  it("IMP-01@main-flows FR 11, AC7: a file being uploaded has the same bar with the words of the upload", async () => {
    let answer: (r: Reply) => void = () => undefined;
    const server = draft(() => [parsed(F1)], {
      "POST /v1/import/batches/{b}/files": () => new Promise<Reply>((r) => (answer = r)),
    });
    open(server);
    await screen.findByText("a.csv");
    pick([csv("d.csv")]);
    const row = await waitFor(() => rowOf("d.csv"));
    expect(within(row).getByText("Завантажуємо…")).toBeTruthy();
    barOf(row, "Завантаження файлу d.csv");
    expect(screen.getAllByRole("progressbar")).toHaveLength(1);
    answer("network");
    await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
  });

  it("IMP-01@main-flows FR 11, AC7: the bar is a `link` segment on a `surface-300` pill that moves only without reduced motion", () => {
    const css = readFileSync(resolve(import.meta.dirname, "import.css"), "utf8");
    expect(css).toMatch(/\.imp-bar \{[^}]*--ws-radius-pill[^}]*--ws-surface-300/);
    expect(css).toMatch(/\.imp-bar-fill \{[^}]*--ws-link/);
    expect(/\.imp-bar-fill \{[^}]*\}/.exec(css)![0]).not.toContain("animation");
    expect(css).toMatch(
      /prefers-reduced-motion: no-preference\) \{\s*\.imp-bar-fill \{\s*animation: imp-bar-move var\(--ws-duration-skeleton\) var\(--ws-easing-in-out\) infinite;/,
    );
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

  it("IMP-01@main-flows FR 11: the answer about the bank's categories reads its file again and the steps of the header stay meanwhile", async () => {
    const card = {
      kind: "statement",
      encoding: "utf-8",
      delimiter: ";",
      period: { from: "2026-10-01", to: "2026-10-31" },
      rows: { parsed: 186, inTable: 186 },
      sheets: [],
      categoryQuestion: { default: "bank", choice: "bank" },
    };
    const server = draft((again) => [again ? pending(F1) : parsed(F1, { card }), parsed(F2)], {
      [categoriesOf(F1)]: { status: 200, body: { applicable: true, labels: [] } },
      [categoriesOf(F2)]: { status: 200, body: { applicable: false, labels: [] } },
    });
    open(server);
    await screen.findByText("Чиї категорії в колонці файлу?");
    await waitFor(() => expect(steps()).toContain("Категорії"));
    await new Promise((r) => setTimeout(r, 60));
    const header = steps();
    fireEvent.click(within(rowOf("a.csv")).getByRole("radio", { name: /Ваш розбір/ }));
    await waitFor(() => expect(within(rowOf("a.csv")).getByText("Розбираємо…")).toBeTruthy());
    await new Promise((r) => setTimeout(r, 60));
    expect(steps()).toBe(header);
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
      error: "Помилка. Не вдалося закрити імпорт. Спробуйте ще раз.",
      request: CANCEL,
      done: { status: 200, body: batch("cancelled") } as Reply,
      leaves: "#/import",
    },
    {
      action: "Видалити чернетку",
      title: "Видалити чернетку?",
      text: "Буде видалено: a.csv і ще 1 файл і все, що ви вже обрали. У транзакції нічого не записано. Відновити видалене не можна.",
      busy: "Видаляємо…",
      error: "Помилка. Не вдалося видалити чернетку. Спробуйте ще раз.",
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

  it("IMP-01@main-flows FR 7: «Почати заново» takes a file that never reached the server off the screen too", async () => {
    open(draft(two, { "POST /v1/import/batches/{b}/files": "network" }));
    await screen.findByText("a.csv");
    pick([csv("late.csv")]);
    await screen.findByRole("button", { name: "Прибрати файл late.csv" });
    press("Почати заново");
    fireEvent.click(inDialog("Почати заново"));
    await waitFor(() => expect(window.location.hash).toBe("#/import"));
    await waitFor(() => expect(screen.queryByText("a.csv")).toBeNull());
    expect(screen.queryByText("late.csv")).toBeNull();
  });

  it("IMP-01@main-flows FR 10: a refused file is matched only to one new row of its name, however the name is encoded", async () => {
    const name = "виписка й.csv";
    let sent = false;
    const server = draft(two, {
      "POST /v1/import/batches/{b}/files": () => {
        sent = true;
        return {
          status: 422,
          body: {
            ...(problem(422, "UNSUPPORTED_FORMAT") as { body: object }).body,
            rejection: { code: "UNSUPPORTED_FORMAT" },
          },
        };
      },
      "GET /v1/import/batches/{b}": () => ({
        status: 200,
        body: {
          ...batch("parsed", 2, sent ? 1 : 0),
          fileList: [
            file(F1, name),
            file(F2, "b.csv"),
            ...(sent ? [file(F3, name, { status: "rejected", rejectionCode: "UNSUPPORTED_FORMAT" })] : []),
          ],
        },
      }),
    });
    open(server);
    await screen.findByText(name, { selector: ".imp-name" });
    pick([csv(name.normalize("NFD")), csv(name.normalize("NFD"))]);
    // The ready row, the server's refused row and the one sent file the server made no row for.
    await waitFor(() => {
      const names = [...document.querySelectorAll(".imp-name")].map((n) => n.textContent!.normalize("NFC"));
      expect(names.filter((n) => n === name)).toHaveLength(3);
      expect(screen.queryByRole("progressbar")).toBeNull();
    });
  });

  for (const rows of [2, 1]) {
    it(`ENG-05@engine AC 15: two refused files whose names are one once shortened, ${rows} rows made: no file is lost or shown twice`, async () => {
      // Synthetic account numbers with the same last 4 digits; the server answers with the shortened name.
      const local = ["vypyska 26001234567.csv", "vypyska 26009994567.csv"] as const;
      const short = "vypyska …4567.csv";
      let sent = false;
      const server = draft(two, {
        "POST /v1/import/batches/{b}/files": () => {
          sent = true;
          return {
            status: 422,
            body: {
              ...(problem(422, "UNSUPPORTED_FORMAT") as { body: object }).body,
              rejection: { code: "UNSUPPORTED_FORMAT" },
            },
          };
        },
        "GET /v1/import/batches/{b}": () => ({
          status: 200,
          body: {
            ...batch("parsed", 2, sent ? rows : 0),
            fileList: [
              file(F1, "a.csv"),
              file(F2, "b.csv"),
              ...(sent ? [F3, CARD].slice(0, rows) : []).map((id) =>
                file(id, short, { status: "rejected", rejectionCode: "UNSUPPORTED_FORMAT" }),
              ),
            ],
          },
        }),
      });
      open(server);
      await screen.findByText("a.csv", { selector: ".imp-name" });
      pick(local.map((n) => csv(n)));
      await waitFor(() => {
        expect(screen.queryByRole("progressbar")).toBeNull();
        const names = [...document.querySelectorAll(".imp-name")].map((n) => n.textContent);
        expect(names.filter((n) => n === short)).toHaveLength(rows);
        // Only the file the server made no row for stays under its own name.
        expect(names.filter((n) => local.includes(n as (typeof local)[number]))).toHaveLength(2 - rows);
      });
    });
  }

  for (const [name, now, leaves] of [
    ["«скасовано»: the first answer was lost, so it counts as done", "cancelled", true],
    ["still open: the dialog stays with an error", "parsed", false],
  ] as const) {
    it(`IMP-01@main-flows FR 7: «Почати заново» refused because of the batch's state reads the batch; ${name}`, async () => {
      let asked = false;
      const server = draft(two, {
        [CANCEL]: () => {
          asked = true;
          return problem(409, "BATCH_STATE_CONFLICT");
        },
        "GET /v1/import/batches/{b}": () => ({
          status: 200,
          body: { ...batch(asked ? now : "parsed", 2), fileList: [file(F1, "a.csv"), file(F2, "b.csv")] },
        }),
      });
      open(server);
      await screen.findByText("a.csv");
      press("Почати заново");
      fireEvent.click(inDialog("Почати заново"));
      if (leaves) return waitFor(() => expect(window.location.hash).toBe("#/import"));
      await within(dialog()!).findByText(KINDS[0]!.error);
      expect(window.location.hash).toBe(`#/import/${BATCH}`);
    });
  }

  it("IMP-01@main-flows FR 7: another batch opened meanwhile closes the dialog, and the late answer leaves its rows and address", async () => {
    let answer: (r: Reply) => void = () => undefined;
    const server = draft(two, { [CANCEL]: () => new Promise<Reply>((r) => (answer = r)) });
    open(server);
    await screen.findByText("a.csv");
    press("Почати заново");
    fireEvent.click(inDialog("Почати заново"));
    await waitFor(() => expect(sentOf(server)).toHaveLength(1));
    window.location.hash = `#/import/${OTHER}`;
    await waitFor(() => expect(dialog()).toBeNull());
    await screen.findByText("a.csv");
    answer({ status: 200, body: batch("cancelled") });
    await new Promise((r) => setTimeout(r, 60));
    expect(window.location.hash).toBe(`#/import/${OTHER}`);
    expect(screen.getByText("a.csv")).toBeTruthy();
  });

  it("FLW-17@PoC FR 3, IMP-01@main-flows FR 7: «Почати заново» keeps the account of the card in the address", async () => {
    renderAt(`#/import/${BATCH}?account=${SAVINGS}`, draft(two).client);
    await screen.findByText("a.csv");
    press("Почати заново");
    fireEvent.click(inDialog("Почати заново"));
    await waitFor(() => expect(window.location.hash).toBe(`#/import?account=${SAVINGS}`));
  });
});

describe("IMP-01@main-flows FR 9 (guide 8.2): the step says that nothing is written yet", () => {
  const UK = "Нічого ще не записано: це станеться лише після «Застосувати».";
  const opened = (over: Record<string, unknown>) =>
    api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), ...over, fileList: [file(F1, "a.csv")] },
      },
      [`GET ${PARSE}`]: { status: 200, body: view([parsed(F1)]) },
    });

  it("IMP-01@main-flows FR 9: the empty step says it, naming «Застосувати»", async () => {
    renderAt("#/import", api().client);
    expect(await screen.findByText(UK)).toBeTruthy();
  });

  it("IMP-01@main-flows FR 9: a draft opened by its address says it too", async () => {
    open(opened({}));
    await screen.findByText("a.csv");
    expect(screen.getByText(UK)).toBeTruthy();
  });

  it.each([
    ["applied", { state: "applied" }],
    ["rolled back", { state: "rolled-back" }],
    ["being applied", { applying: true }],
  ])("IMP-01@main-flows FR 9: an import that is %s does not say it", async (_name, over) => {
    open(opened(over));
    await screen.findByText("a.csv");
    expect(screen.queryByText(UK)).toBeNull();
  });
});

describe("IMP-01@main-flows FR 7: the dialogs and the text of the step «Файли»", () => {
  const INTRO = /Обрані разом у вікні вибору або перетягнуті на екран/;
  const withFile = () =>
    api({
      "GET /v1/import/batches/{b}": {
        status: 200,
        body: { ...batch("parsed", 1), fileList: [file(F1, "a.csv")] },
      },
      [`GET ${PARSE}`]: { status: 200, body: view([parsed(F1)]) },
    });

  it.each(["Почати заново", "Видалити чернетку"])(
    "IMP-01@main-flows FR 7: the cross of «%s» closes the dialog and sends nothing",
    async (action) => {
      const server = withFile();
      open(server);
      await screen.findByText("a.csv");
      press(action);
      fireEvent.click(inDialog("Закрити"));
      await waitFor(() => expect(dialog()).toBeNull());
      expect(server.sent.filter((s) => s.method === "DELETE" || s.path.endsWith("/cancel"))).toEqual([]);
    },
  );

  it("IMP-08@main-flows FR 4: with no file the step does not speak of chosen files", async () => {
    renderAt("#/import", api().client);
    await screen.findByText(/Нічого ще не записано/);
    expect(screen.queryByText(INTRO)).toBeNull();
  });

  it("IMP-08@main-flows FR 4: with a file it does", async () => {
    open(withFile());
    await screen.findByText("a.csv");
    expect(screen.getByText(INTRO)).toBeTruthy();
  });
});
