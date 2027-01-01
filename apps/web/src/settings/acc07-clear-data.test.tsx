import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import {
  fakeApi,
  problem,
  renderAt,
  resetAuthState,
  TOKEN,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { CLEAR_POLL_MS, DELETED } from "./ClearData.tsx";

/**
 * ACC-07@accounts (UI part, screens S-303, S-304) over the merged API: `GET`/`POST /v1/space/clear-data`, the retry and
 * the step-up `clear-data`. Synthetic values only; the step-up confirmation is built at run time.
 */
const PROFILE = {
  name: "Олена Коваленко",
  email: "olena@example.test",
  locale: "uk-UA",
  timeZone: "Europe/Kyiv",
};
const TOKEN_2 = "C".repeat(43);
const PASSWORD = ["synthetic", "current", "value", "7"].join("-");
const REQUEST_ID = "6f9619ff-8b86-4d11-b42d-00c04fc964ff";
const WHEN = "2026-12-07T10:00:00.000Z";
const IDLE: Reply = ok({ state: "idle", failed: false });
const RUNNING: Reply = ok({ state: "running", failed: false, requestId: REQUEST_ID, requestedAt: WHEN });
const FAILED: Reply = ok({
  state: "running",
  failed: true,
  requestId: REQUEST_ID,
  requestedAt: WHEN,
  failedAt: WHEN,
});
const DONE: Reply = ok({ state: "completed", failed: false, requestId: REQUEST_ID, completedAt: WHEN });

function ok(body: unknown): Reply {
  return { status: 200, body };
}

/** What the server answers `GET` with; the accepted start or retry moves it to «running», as the real one does. */
let serverState: Reply = IDLE;
const started = (retry = false): Reply => {
  serverState = RUNNING;
  return ok(retry ? { state: "running" } : { state: "running", requestId: REQUEST_ID, requestedAt: WHEN });
};

const consoleLines: string[] = [];
beforeAll(() => {
  const proto = HTMLDialogElement.prototype as HTMLDialogElement & { showModal(): void; close(): void };
  proto.showModal = function (this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  proto.close = function (this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
});
beforeEach(() => {
  serverState = IDLE;
  installMatchMedia({ width: 1280 });
  resetAuthState();
  consoleLines.length = 0;
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      consoleLines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    });
  }
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

type Handlers = Record<string, Reply | ((c: Call) => Reply | Promise<Reply>)>;
const open = async (handlers: Handlers, hash = "#/settings") => {
  const api = fakeApi({
    "GET /v1/profile": ok(PROFILE),
    "GET /v1/space/clear-data": () => serverState,
    ...handlers,
  });
  renderAt(hash, api.client);
  return api;
};
const openDialogButton = () => screen.findByRole("button", { name: "Очистити всі дані" });
const dialog = () => screen.getByRole("dialog", { name: "Очистити всі дані?" });
const stepUpDialog = () => screen.getByRole("dialog", { name: "Підтвердіть, що це ви" });
const confirmButton = () => within(dialog()).getByRole("button", { name: "Видалити назавжди" });
const word = (value: string) =>
  fireEvent.change(within(dialog()).getByLabelText("Слово підтвердження"), { target: { value } });
async function openAndType(value = "ВИДАЛИТИ") {
  fireEvent.click(await openDialogButton());
  word(value);
}
function enterPassword() {
  fireEvent.change(within(stepUpDialog()).getByLabelText(/^Поточний пароль/), {
    target: { value: PASSWORD },
  });
  fireEvent.click(within(stepUpDialog()).getByRole("button", { name: "Підтвердити" }));
}
const stepUpOk = (tokens: string[]): Handlers => ({
  "POST /v1/session/step-up": () => ok({ stepUpToken: tokens.shift(), expiresInS: 300 }),
});
const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === "POST" && c.path === path);

describe("ACC-07@accounts AC1, FR 1: the block lists what goes and what stays, warns, and the confirm button is disabled", () => {
  it("shows both lists and the irreversibility warning; «Видалити назавжди» is disabled until the word", async () => {
    await open({});
    const block = await screen.findByRole("group", { name: "Очистити всі дані" });
    for (const w of [
      "Рахунки",
      "Транзакції",
      "Імпорти",
      "Файли",
      "Категорії",
      "Правила",
      "Бюджет",
      "Цілі",
      "Регулярні платежі",
      "Борги",
    ])
      expect(within(block).getByText(w)).toBeTruthy();
    for (const w of ["Акаунт", "Вхід і наявні сесії", "Профіль і мова"])
      expect(within(block).getByText(w)).toBeTruthy();
    expect(within(block).getByText(/не можна відмінити/)).toBeTruthy();
    fireEvent.click(within(block).getByRole("button", { name: "Очистити всі дані" }));
    expect(confirmButton()).toHaveProperty("ariaDisabled", "true");
  });
});

/**
 * Which item of the page's list names what each module of the erasure run deletes; `null`: not named (derived values,
 * names made from the transactions, list settings, the history of changes). A module added to the run fails here.
 */
const NAMED_AS: Record<string, (typeof DELETED)[number] | null> = {
  accounts: "accounts",
  ledger: "accounts",
  transactions: "transactions",
  transferMatching: "transactions",
  bulkActions: "transactions",
  importSessions: "imports",
  importRecipes: "imports",
  fileStorage: "files",
  categories: "categories",
  categorization: "rules",
  budget: "budget",
  goals: "goals",
  recurring: "recurring",
  liabilities: "debts",
  debtPayoff: "debts",
  merchants: null,
  reports: null,
  savedViews: null,
  audit: null,
};

describe("ACC-07@accounts FR 1, FR 2: the list names what the erasure run deletes", () => {
  it("every module the run erases has its place in the list (or a recorded reason not to)", () => {
    const run = readFileSync(
      join(
        dirname(fileURLToPath(import.meta.url)),
        "../../../api/src/modules/data-erasure/application/erasure.ts",
      ),
      "utf8",
    );
    const modules = [...run.matchAll(/readonly (\w+): \{ eraseHousehold\b/g)].map((m) => m[1]!);
    expect(modules.sort()).toEqual(Object.keys(NAMED_AS).sort());
    expect(new Set(Object.values(NAMED_AS).filter(Boolean))).toEqual(new Set(DELETED));
  });
});

describe("ACC-07@accounts AC2, FR 5: a wrong word keeps the button disabled; a server refusal is shown", () => {
  it.each([["видалити"], ["Видалити"], ["ВИДАЛИТИ "], [" ВИДАЛИТИ"], ["DELETE"], [""]])(
    "the word «%s» → disabled, «Введіть точно ВИДАЛИТИ», nothing sent",
    async (typed) => {
      const { calls } = await open({});
      await openAndType(typed);
      expect(confirmButton()).toHaveProperty("ariaDisabled", "true");
      expect(within(dialog()).getByText("Введіть точно ВИДАЛИТИ")).toBeTruthy();
      expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    },
  );

  it("ACC-07@poc FR 3, guide 7.4: the dialog repeats what goes and what stays, as the page's lists do", async () => {
    await open({});
    fireEvent.click(await openDialogButton());
    const described = dialog().getAttribute("aria-describedby")!;
    const text = document.getElementById(described)!.textContent ?? "";
    expect(text).toContain(
      "Буде видалено назавжди: рахунки, транзакції, імпорти, файли, категорії, правила, бюджет, цілі, регулярні платежі, борги.",
    );
    expect(text).toContain("Лишиться: акаунт, вхід і наявні сесії, профіль і мова.");
    expect(text).toContain("Щоб підтвердити, введіть слово ВИДАЛИТИ.");
  });

  it("the exact word enables the button and removes the hint", async () => {
    await open({});
    await openAndType();
    expect(confirmButton()).toHaveProperty("disabled", false);
    expect(within(dialog()).queryByText("Введіть точно ВИДАЛИТИ")).toBeNull();
  });

  it("the server's own 400 (not just the disabled button) shows «Введіть точно ВИДАЛИТИ» and nothing starts", async () => {
    await open({
      ...stepUpOk([TOKEN]),
      "POST /v1/space/clear-data": problem(400, "VALIDATION_FAILED"),
    });
    await openAndType();
    fireEvent.change(within(dialog()).getByLabelText("Слово підтвердження"), {
      target: { value: "ВИДАЛИТИ" },
    });
    fireEvent.click(confirmButton());
    enterPassword();
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain("Введіть точно ВИДАЛИТИ");
    expect(screen.queryAllByRole("status").filter((s) => s.textContent !== "")).toHaveLength(0); // the empty live region of «Про застосунок» is always there
  });

  it("the English interface accepts exactly «DELETE» and still sends the server's word", async () => {
    window.history.replaceState(null, "", "/?lang=en");
    const { calls } = await open({
      ...stepUpOk([TOKEN]),
      "POST /v1/space/clear-data": () => started(),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Clear all data" }));
    const d = screen.getByRole("dialog", { name: "Clear all data?" });
    const field = within(d).getByLabelText("Confirmation word");
    for (const wrong of ["delete", "ВИДАЛИТИ", "DELETE "]) {
      fireEvent.change(field, { target: { value: wrong } });
      expect(within(d).getByRole("button", { name: "Delete permanently" })).toHaveProperty(
        "ariaDisabled",
        "true",
      );
    }
    expect(within(d).getByText("Type exactly DELETE")).toBeTruthy();
    fireEvent.change(field, { target: { value: "DELETE" } });
    fireEvent.click(within(d).getByRole("button", { name: "Delete permanently" }));
    const su = await screen.findByRole("dialog", { name: "Confirm it’s you" });
    expect(within(su).getByText(/To delete all data/)).toBeTruthy();
    fireEvent.change(within(su).getByLabelText(/^Current password/), { target: { value: PASSWORD } });
    fireEvent.click(within(su).getByRole("button", { name: "Confirm" }));
    await screen.findByText("Clearing is in progress");
    expect(posts(calls, "/v1/space/clear-data")[0]!.body).toEqual({
      confirmation: "ВИДАЛИТИ",
      stepUpToken: TOKEN,
    });
  });
});

describe("ACC-07@accounts AC3, FR 5: step-up first, nothing sent before it, then the dialog again; the server's refusal is handled", () => {
  it("«Видалити назавжди» asks for the password; the request follows only after it, with the one-time confirmation", async () => {
    const { calls } = await open({
      ...stepUpOk([TOKEN]),
      "POST /v1/space/clear-data": () => started(),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    expect(stepUpDialog()).toBeTruthy();
    expect(within(stepUpDialog()).getByText(/Щоб видалити всі дані/)).toBeTruthy();
    expect(posts(calls, "/v1/space/clear-data")).toEqual([]);
    enterPassword();
    await screen.findByText("Очищення триває");
    expect(posts(calls, "/v1/session/step-up")[0]!.body).toEqual({
      action: "clear-data",
      password: PASSWORD,
    });
    expect(posts(calls, "/v1/space/clear-data")).toHaveLength(1);
    expect(posts(calls, "/v1/space/clear-data")[0]!.body).toEqual({
      confirmation: "ВИДАЛИТИ",
      stepUpToken: TOKEN,
    });
  });

  it("STEP_UP_REQUIRED (an old or used confirmation): the password is asked again, then the dialog comes back with the word", async () => {
    const tokens = [TOKEN, TOKEN_2];
    const { calls } = await open({
      ...stepUpOk(tokens),
      "POST /v1/space/clear-data": (c) =>
        (c.body as { stepUpToken: string }).stepUpToken === TOKEN
          ? problem(403, "STEP_UP_REQUIRED")
          : started(),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    await within(await screen.findByRole("dialog", { name: "Підтвердіть, що це ви" })).findByText(
      /Підтвердження більше не діє/,
    );
    // Closing it returns to the confirmation dialog: the word is kept and nothing more is sent.
    fireEvent.click(within(stepUpDialog()).getByRole("button", { name: "Скасувати" }));
    expect(screen.queryByRole("dialog", { name: "Підтвердіть, що це ви" })).toBeNull();
    expect(within(dialog()).getByLabelText("Слово підтвердження")).toHaveProperty("value", "ВИДАЛИТИ");
    expect(posts(calls, "/v1/space/clear-data")).toHaveLength(1);
    fireEvent.click(confirmButton());
    enterPassword();
    await screen.findByText("Очищення триває");
    expect(
      posts(calls, "/v1/space/clear-data").map((c) => (c.body as { stepUpToken: string }).stepUpToken),
    ).toEqual([TOKEN, TOKEN_2]);
  });

  it("a wrong password in the step-up starts nothing", async () => {
    const { calls } = await open({
      "POST /v1/session/step-up": problem(403, "STEP_UP_PASSWORD_INVALID"),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    await within(stepUpDialog()).findByText("Пароль не підійшов — введіть його ще раз");
    expect(posts(calls, "/v1/space/clear-data")).toEqual([]);
  });

  it("an unexpected answer (500) and a lost connection show a general error with the code, and keep the dialog", async () => {
    let n = 0;
    await open({
      "POST /v1/session/step-up": () => ok({ stepUpToken: n++ === 0 ? TOKEN : TOKEN_2, expiresInS: 300 }),
      "POST /v1/space/clear-data": () => (n === 1 ? problem(500, "INTERNAL") : "network"),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    const first = await within(dialog()).findByRole("alert");
    expect(first.textContent).toContain("Код:");
    fireEvent.click(confirmButton());
    enterPassword();
    await waitFor(() => expect(within(dialog()).getByRole("alert").textContent).not.toBe(first.textContent));
    expect(screen.queryAllByRole("status").filter((s) => s.textContent !== "")).toHaveLength(0); // the empty live region of «Про застосунок» is always there
  });
});

describe("ACC-07@accounts AC9: a second confirmation while one runs makes no second request", () => {
  it("while running the block has no «Очистити всі дані» button and no dialog can be opened", async () => {
    await open({ "GET /v1/space/clear-data": RUNNING });
    await screen.findByText("Очищення триває");
    expect(screen.queryByRole("button", { name: "Очистити всі дані" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("pressing «Видалити назавжди» twice quickly sends one request", async () => {
    let release: (r: Reply) => void = () => {};
    const { calls } = await open({
      ...stepUpOk([TOKEN]),
      "POST /v1/space/clear-data": () => new Promise<Reply>((r) => (release = r)),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    await waitFor(() => expect(posts(calls, "/v1/space/clear-data")).toHaveLength(1));
    const busy = within(dialog()).getByRole("button", { name: "Видаляємо…" });
    expect(busy).toHaveProperty("ariaDisabled", "true");
    fireEvent.click(busy);
    await act(async () => release(started()));
    await screen.findByText("Очищення триває");
    expect(posts(calls, "/v1/space/clear-data")).toHaveLength(1);
  });
});

describe("ACC-07@accounts AC10, FR 7: while it runs the screen shows «триває», blocks editing, survives a reload and polls", () => {
  it("a screen opened (reloaded) during a clearing shows «триває» and turns off the links that change the space's data", async () => {
    await open({ "GET /v1/space/clear-data": RUNNING });
    await screen.findByText(/Очищення триває/);
    const status = screen.getAllByRole("status").find((s) => s.textContent !== "")!;
    expect(status.textContent).toContain("Очищення триває");
    for (const name of [/Додати дані з файлів/, /Налаштувати/, /Перейменувати/]) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("aria-disabled")).toBe("true");
      expect(link.getAttribute("href")).toBeNull();
    }
  });

  it("the state is asked again every few seconds and a failed poll keeps «триває»; polling stops when the screen goes", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let n = 0;
    const { calls } = await open({
      "GET /v1/space/clear-data": () => (++n === 2 ? "network" : RUNNING),
    });
    await screen.findByText("Очищення триває");
    const gets = () => calls.filter((c) => c.path === "/v1/space/clear-data" && c.method === "GET").length;
    expect(gets()).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_POLL_MS));
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_POLL_MS));
    expect(gets()).toBe(3);
    expect(screen.getByText("Очищення триває")).toBeTruthy();
    cleanup();
    const after = gets();
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_POLL_MS * 5));
    expect(gets()).toBe(after);
  });

  it("when the poll says «completed» the app opens the empty space: the start page, the space asked again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let state: Reply = RUNNING;
    const { calls } = await open({ "GET /v1/space/clear-data": () => state });
    await screen.findByText("Очищення триває");
    const spaceCalls = () => calls.filter((c) => c.path === "/v1/space").length;
    const before = spaceCalls();
    state = DONE;
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_POLL_MS));
    await waitFor(() => expect(window.location.hash).toBe("#/planning/budget"));
    await waitFor(() => expect(spaceCalls()).toBeGreaterThan(before));
    expect(screen.queryByText("Очищення триває")).toBeNull();
  });

  it("an old «completed» found at load is not a run: the block is the normal one", async () => {
    await open({ "GET /v1/space/clear-data": DONE });
    await openDialogButton();
    expect(window.location.hash).toBe("#/settings");
  });

  it("a clearing started here shows «триває» and no secret is kept in storage, the URL or the console", async () => {
    await open({
      ...stepUpOk([TOKEN]),
      "POST /v1/space/clear-data": () => started(),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    await screen.findByText("Очищення триває");
    const places = [
      JSON.stringify({ ...localStorage }),
      JSON.stringify({ ...sessionStorage }),
      window.location.href,
      document.cookie,
      consoleLines.join("\n"),
      document.body.outerHTML.replace(/value="[^"]*"/g, ""),
    ].join("\n");
    for (const s of [TOKEN, PASSWORD]) expect(places.includes(s)).toBe(false);
  });
});

describe("ACC-07@accounts AC11, FR 4: another member in an own space → the server refuses and the screen explains", () => {
  it("SPACE_SHARED shows «спершу вилучіть інших учасників»; nothing started; the button deletes nothing", async () => {
    const { calls } = await open({
      ...stepUpOk([TOKEN, TOKEN_2]),
      "POST /v1/space/clear-data": problem(409, "SPACE_SHARED"),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    const alert = await within(dialog()).findByRole("alert");
    expect(alert.textContent).toContain("Спершу вилучіть їх");
    expect(alert.textContent).toContain("Нічого не видалено");
    expect(screen.queryAllByRole("status").filter((s) => s.textContent !== "")).toHaveLength(0); // the empty live region of «Про застосунок» is always there
    expect(posts(calls, "/v1/space/clear-data")).toHaveLength(1);
  });

  it("FORBIDDEN (not the Owner) and a ended session are said plainly", async () => {
    let code = "FORBIDDEN";
    await open({
      ...stepUpOk([TOKEN, TOKEN_2]),
      "POST /v1/space/clear-data": () => problem(code === "FORBIDDEN" ? 403 : 401, code),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    expect((await within(dialog()).findByRole("alert")).textContent).toContain("лише власнику");
    code = "UNAUTHENTICATED";
    fireEvent.click(confirmButton());
    enterPassword();
    await waitFor(() => expect(within(dialog()).getByRole("alert").textContent).toContain("Сесію завершено"));
  });
});

describe("ACC-07@accounts AC7, FR 7: a failed clearing shows the error and «Повторити»", () => {
  beforeEach(() => {
    serverState = FAILED;
  });
  it("«failed» → error and «Повторити»; the retry goes to the retry route without a new step-up and shows «триває»", async () => {
    const { calls } = await open({
      "POST /v1/space/clear-data/retry": () => started(true),
    });
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Очищення не вдалося завершити");
    expect(screen.queryByRole("button", { name: "Очистити всі дані" })).toBeNull();
    fireEvent.click(within(alert).getByRole("button", { name: "Повторити" }));
    await screen.findByText("Очищення триває");
    expect(posts(calls, "/v1/space/clear-data/retry")).toHaveLength(1);
    expect(posts(calls, "/v1/session/step-up")).toEqual([]);
    expect(posts(calls, "/v1/space/clear-data")).toEqual([]);
  });

  it("a failed retry (500, lost connection) keeps the error and «Повторити» with the code", async () => {
    let n = 0;
    await open({
      "POST /v1/space/clear-data/retry": () => (++n === 1 ? problem(500, "INTERNAL") : "network"),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Повторити" }));
    await screen.findByText(/Не вдалося повторити/);
    expect(screen.getByText(/Код:/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Повторити" }));
    await waitFor(() => expect(n).toBe(2));
    await screen.findByText(/Не вдалося повторити/);
    expect(screen.getByRole("button", { name: "Повторити" })).toBeTruthy();
  });

  it("409 «nothing to retry»: the user is told, and the state is asked again (here it runs again)", async () => {
    let state: Reply = FAILED;
    const { calls } = await open({
      "GET /v1/space/clear-data": () => state,
      "POST /v1/space/clear-data/retry": problem(409, "CLEAR_NOTHING_TO_RETRY"),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Повторити" }));
    state = RUNNING;
    await screen.findByText("Очищення триває");
    expect(
      screen.getByText(/Повторювати нічого: очищення вже завершилось або виконується знову/),
    ).toBeTruthy();
    expect(
      calls.filter((c) => c.method === "GET" && c.path === "/v1/space/clear-data").length,
    ).toBeGreaterThan(1);
    expect(posts(calls, "/v1/space/clear-data/retry")).toHaveLength(1);
  });

  it("pressing «Повторити» twice sends one retry", async () => {
    let release: (r: Reply) => void = () => {};
    const { calls } = await open({
      "POST /v1/space/clear-data/retry": () => new Promise<Reply>((r) => (release = r)),
    });
    const button = await screen.findByRole("button", { name: "Повторити" });
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(posts(calls, "/v1/space/clear-data/retry")).toHaveLength(1));
    await act(async () => release(started(true)));
    await screen.findByText("Очищення триває");
    expect(posts(calls, "/v1/space/clear-data/retry")).toHaveLength(1);
  });
});

describe("ACC-07@accounts states: loading, load error and the function off", () => {
  it("a failed first read shows an error with «Спробувати ще раз» that reads again", async () => {
    let n = 0;
    await open({ "GET /v1/space/clear-data": () => (++n === 1 ? "network" : IDLE) });
    const alert = await screen.findByText("Не вдалося перевірити стан очищення");
    expect(alert).toBeTruthy();
    fireEvent.click(
      within(alert.closest("[role=status]") as HTMLElement).getByRole("button", {
        name: "Спробувати ще раз",
      }),
    );
    await openDialogButton();
  });

  it("the function switched off (404) shows no block", async () => {
    await open({ "GET /v1/space/clear-data": problem(404, "NOT_FOUND") });
    await screen.findByRole("heading", { name: "Дані" });
    await waitFor(() => expect(screen.queryByRole("group", { name: "Очистити всі дані" })).toBeNull());
  });
});

describe("ACC-07@accounts AC7, AC10 (security review #1311): a failed clearing is not finished, so the links stay off", () => {
  it("«failed» turns off the links that change the space's data, as «триває» does", async () => {
    serverState = FAILED;
    await open({});
    await screen.findByText("Очищення не вдалося завершити");
    for (const name of [/Додати дані з файлів/, /Налаштувати/, /Перейменувати/]) {
      const link = screen.getByRole("link", { name });
      expect(link.getAttribute("aria-disabled")).toBe("true");
      expect(link.getAttribute("href")).toBeNull();
    }
  });
});

describe("CMP-21@ds AC12, FR 7: a wrong password in step-up", () => {
  it("shows «Пароль не підійшов — введіть його ще раз» under the field with no hint, keeps the focus there and announces it", async () => {
    await open({
      "POST /v1/session/step-up": () => problem(403, "STEP_UP_PASSWORD_INVALID"),
    });
    await openAndType();
    fireEvent.click(confirmButton());
    enterPassword();
    const message = await within(stepUpDialog()).findByText(/Пароль не підійшов — введіть його ще раз/);
    const field = within(stepUpDialog()).getByLabelText(/^Поточний пароль/);
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("autocomplete")).toBe("current-password");
    expect(message.closest('[role="alert"]')).not.toBeNull();
    expect(within(stepUpDialog()).queryByText(/спроб/i)).toBeNull();
  });
});

describe("security review #2239: the step-up password after an answer", () => {
  it.each([
    ["a wrong password", problem(403, "STEP_UP_PASSWORD_INVALID")],
    ["a server error", problem(500, "INTERNAL")],
  ])(
    "%s: the field is empty and hidden again, and no alert or page text holds the password",
    async (_n, reply) => {
      await open({ "POST /v1/session/step-up": () => reply });
      await openAndType();
      fireEvent.click(confirmButton());
      fireEvent.click(within(stepUpDialog()).getByRole("button", { name: "Показати пароль" }));
      expect(
        within(stepUpDialog())
          .getByLabelText(/^Поточний пароль/)
          .getAttribute("type"),
      ).toBe("text");
      enterPassword();
      await within(stepUpDialog()).findByRole("alert");
      const field = within(stepUpDialog()).getByLabelText(/^Поточний пароль/);
      expect(field).toHaveProperty("value", "");
      expect(field.getAttribute("type")).toBe("password");
      expect(document.documentElement.outerHTML.includes(PASSWORD)).toBe(false);
      expect(consoleLines.join("\n").includes(PASSWORD)).toBe(false);
    },
  );
});
