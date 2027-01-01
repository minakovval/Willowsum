import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { REFRESH_GAP_MS, SESSION_CHECKED_KEY, SESSION_END_KEY, SIGNED_IN_KEY } from "./session.ts";
import { createAuthClient } from "./api.ts";
import { fakeApi, plain, problem, renderAt, resetAuthState, type Reply } from "./testing.tsx";

/**
 * ACC-04@poc on the web (S-004 «Сесію завершено…», canvas PocSignInSessionEnded): the client tells the server about
 * user actions only, never counts down or warns, and opens the sign-in screen with the reason once the server ends
 * the session. The timeout itself is the server's (apps/api …/acc04-sessions.it.test.ts).
 */
const SESSION_OK: Reply = { status: 200, body: { name: "Олена", email: "olena@example.com" } };
const REFRESHED: Reply = { status: 200, body: { status: "active", idleTimeoutS: 900, expiresInS: 43_000 } };

function ended(reason: string): Reply {
  const reply = problem(401, "SESSION_ENDED") as {
    status: number;
    body: object;
    headers: Record<string, string>;
  };
  return { ...reply, body: { ...reply.body, sessionEndReason: reason } };
}

const refreshes = (calls: readonly { method: string; path: string }[]) =>
  calls.filter((c) => c.method === "POST" && c.path === "/v1/session/refresh").length;
// The shell also reads the space's name (ACC-08@poc FR 2): only the session reads count here.
const sessionReads = (calls: readonly { method: string; path: string }[]) =>
  calls.filter((c) => c.method === "GET" && c.path === "/v1/session").length;
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  // This browser signed in earlier (SignInPage sets it).
  localStorage.setItem(SIGNED_IN_KEY, "1");
});
afterEach(() => vi.useRealTimers());

describe("ACC-04@poc web session", () => {
  it("ACC-04@poc AC1: after 15 min idle the next action opens «Вхід» with «Сесію завершено через бездіяльність»; no countdown", async () => {
    const { client, calls } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": ended("idle"),
    });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(sessionReads(calls)).toBe(1));
    // Nothing on the page counts down or warns before the end (FR 1: «без попередження з відліком»).
    expect(screen.queryByRole("timer")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(heading()).toBe("Вхід"));
    const notice = screen.getByText(/Сесію завершено через бездіяльність/).closest('[role="status"]')!;
    expect(plain(notice.textContent)).toContain("Сесію завершено через бездіяльність");
    expect(plain(notice.textContent)).toContain("Минуло 15 хвилин без дій.");
    // The marker is an icon next to the words: not the colour alone (NFR-08).
    expect(notice.querySelector(".auth-notice-icon svg")).not.toBeNull();
    // The reason does not stay in the address: a reload shows the plain screen.
    expect(window.location.hash).toBe("#/login");
  });

  it("ACC-04@poc «Стани інтерфейсу»: an end from another device says «Сесію завершено з іншого пристрою»", async () => {
    const { client } = fakeApi({ "GET /v1/session": ended("ended-elsewhere") });
    renderAt("#/money/accounts", client);
    expect(plain((await screen.findByText(/Сесію завершено з іншого пристрою/)).textContent)).toContain(
      "з іншого пристрою",
    );
    expect(heading()).toBe("Вхід");
  });

  it("ACC-04@poc AC5: after the 12 h limit the plain sign-in screen opens, with no idle message", async () => {
    const { client } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": ended("expired"),
    });
    renderAt("#/planning/goals", client);
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toBeTruthy());
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(document.body, { key: "a" });
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(screen.queryByText(/Сесію завершено/)).toBeNull();
  });

  it("ACC-04@poc AC5: at the 12 h end the browser drops the cookie (Max-Age), the server answers UNAUTHENTICATED and «Вхід» opens", async () => {
    const { client } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": problem(401, "UNAUTHENTICATED"),
    });
    renderAt("#/planning/goals", client);
    await waitFor(() => expect(heading()).toBe("Цілі"));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(document.body, { key: "a" });
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(screen.queryByText(/Сесію завершено/)).toBeNull();
    expect(JSON.parse(localStorage.getItem(SESSION_END_KEY)!)).toMatchObject({ reason: "expired" });
  });

  it("ACC-04@poc FR 1: user actions extend the session, at most one refresh per gap; background requests never do", async () => {
    const { client, calls } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": REFRESHED,
      "GET /v1/debts": { status: 200, body: { debts: [] } },
    });
    // «Борги» loads its data in the background: that is no user action.
    renderAt("#/planning/debts", client);
    await waitFor(() => expect(calls.some((c) => c.path === "/v1/debts")).toBe(true));
    await waitFor(() => expect(calls.some((c) => c.path === "/v1/session")).toBe(true));
    expect(refreshes(calls)).toBe(0);

    vi.useFakeTimers({ shouldAdvanceTime: true });
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(refreshes(calls)).toBe(1));
    // A burst of actions inside the gap sends nothing more at once …
    fireEvent.keyDown(document.body, { key: "x" });
    fireEvent.pointerDown(document.body);
    await act(async () => {
      await Promise.resolve();
    });
    expect(refreshes(calls)).toBe(1);
    // … and its last action is sent when the gap is over, so the server's idle time starts from it.
    await act(async () => {
      vi.advanceTimersByTime(REFRESH_GAP_MS);
    });
    await waitFor(() => expect(refreshes(calls)).toBe(2));
  });

  it("ACC-04@poc FR 1: a navigation inside the app counts as an action", async () => {
    const { client, calls } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": REFRESHED,
    });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(sessionReads(calls)).toBe(1));
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      window.location.hash = "#/planning/goals";
    });
    await waitFor(() => expect(refreshes(calls)).toBe(1));
  });

  it("ACC-04@poc FR 1: without a session nothing is sent for actions", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": problem(401, "UNAUTHENTICATED") });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(sessionReads(calls)).toBe(1));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.pointerDown(document.body);
    await act(async () => {
      await Promise.resolve();
    });
    expect(refreshes(calls)).toBe(0);
    await waitFor(() => expect(heading()).toBe("Вхід"));
  });

  it("ACC-04@poc FR 2, AC2: unsaved form data are lost at the end and no draft is kept; after signing in the form is empty", async () => {
    const { client, calls } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": ended("idle"),
      "POST /v1/sessions": { status: 200, body: { status: "signed-in" } },
    });
    renderAt("#/planning/recurring/new", client);
    await waitFor(() => expect(calls.some((c) => c.path === "/v1/session")).toBe(true));
    await act(async () => {
      await Promise.resolve();
    });
    const field = screen.getAllByRole("textbox")[0] as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Оренда квартири" } });
    fireEvent.pointerDown(field);
    await screen.findByText(/Сесію завершено через бездіяльність/);

    const stored = [...Object.values({ ...localStorage }), ...Object.values({ ...sessionStorage })].join(" ");
    expect(stored).not.toContain("Оренда квартири");

    fireEvent.change(screen.getByRole("textbox", { name: /^Пошта/ }), {
      target: { value: "olena@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^Пароль/, { selector: "input" }), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Увійти/ }));
    await waitFor(() => expect(window.location.hash).toBe("#/planning/budget"));
    act(() => {
      window.location.hash = "#/planning/recurring/new";
    });
    await waitFor(() => expect(screen.getAllByRole("textbox").length).toBeGreaterThan(0));
    for (const box of screen.getAllByRole("textbox"))
      expect((box as HTMLInputElement).value).not.toBe("Оренда квартири");
  });

  it("ACC-04@poc FR 3, AC3: the end reached in another tab of the browser opens «Вхід» here at once", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(sessionReads(calls)).toBe(1));
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: SESSION_END_KEY,
          newValue: JSON.stringify({ reason: "signed-out", at: Date.now() }),
        }),
      );
    });
    await waitFor(() => expect(heading()).toBe("Вхід"));
    // A sign-out shows the plain screen.
    expect(screen.queryByText(/Сесію завершено/)).toBeNull();
  });

  it("ACC-04@poc FR 3, AC3: a tab that learns of the end tells the other tabs", async () => {
    const { client } = fakeApi({ "GET /v1/session": ended("idle") });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(heading()).toBe("Вхід"));
    expect(JSON.parse(localStorage.getItem(SESSION_END_KEY)!)).toMatchObject({ reason: "idle" });
  });

  it("ACC-04@poc FR 3, AC3: activity in another tab is not overruled here — only the server ends the shared session", async () => {
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(sessionReads(calls)).toBe(1));
    // The page is shown again after a long time; the server says the session lives (another tab was active).
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(calls.filter((c) => c.path === "/v1/session").length).toBe(2));
    expect(heading()).toBe("Бюджет");
  });

  it("ACC-04@poc EC2: a browser woken after the timeout shows «Вхід» once the page is shown again", async () => {
    let asleep = false;
    const { client } = fakeApi({ "GET /v1/session": () => (asleep ? ended("idle") : SESSION_OK) });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(heading()).toBe("Бюджет"));
    asleep = true;
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByText(/Сесію завершено через бездіяльність/);
  });

  it("ACC-04@poc AC7: until the password is changed, the right password gets «Спершу змініть пароль»", async () => {
    const { client } = fakeApi({ "POST /v1/sessions": problem(403, "PASSWORD_RESET_REQUIRED") });
    renderAt("#/login", client);
    fireEvent.change(screen.getByRole("textbox", { name: /^Пошта/ }), {
      target: { value: "olena@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^Пароль/, { selector: "input" }), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Увійти/ }));
    const alert = await screen.findByRole("alert");
    expect(plain(alert.textContent)).toContain("Помилка.");
    expect(plain(alert.textContent)).toContain("Спершу змініть пароль за посиланням");
    expect((screen.getByLabelText(/^Пароль/, { selector: "input" }) as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("link", { name: "Забули пароль?" }).getAttribute("href")).toBe(
      "#/password/reset",
    );
  });

  it("ACC-04@poc FR 1: a page load of a browser that never signed in sends nothing (the public budget of NFR-14 FR 5 is shared with sign-in)", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(heading()).toBe("Бюджет"));
    fireEvent.pointerDown(document.body);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls.filter((c) => c.path.startsWith("/v1/session"))).toEqual([]);
  });

  it("ACC-04@poc FR 1: signing in marks the browser, and the start page keeps the session", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const { client, calls } = fakeApi({
      "POST /v1/sessions": { status: 200, body: { status: "signed-in" } },
      "GET /v1/session": SESSION_OK,
    });
    renderAt("#/login", client);
    fireEvent.change(screen.getByRole("textbox", { name: /^Пошта/ }), {
      target: { value: "olena@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^Пароль/, { selector: "input" }), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Увійти/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "GET" && c.path === "/v1/session")).toBe(true));
    expect(localStorage.getItem(SIGNED_IN_KEY)).not.toBeNull();
  });

  it("ACC-04@poc FR 1: a page load within a minute of another read sends nothing, but actions still extend the session", async () => {
    localStorage.setItem(SESSION_CHECKED_KEY, String(Date.now()));
    const { client, calls } = fakeApi({
      "GET /v1/session": SESSION_OK,
      "POST /v1/session/refresh": REFRESHED,
    });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(heading()).toBe("Бюджет"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls.filter((c) => c.path === "/v1/session")).toEqual([]);
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(refreshes(calls)).toBe(1));
  });

  it("ACC-04@poc FR 1: the link and sign-in pages never read the session, even for a signed-in browser", async () => {
    const { client, calls } = fakeApi({});
    for (const hash of ["#/login", "#/signup", "#/password/reset", "#/not-me"]) {
      const view = renderAt(hash, client);
      fireEvent.pointerDown(document.body);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await act(async () => {
        await Promise.resolve();
      });
      view.unmount();
    }
    expect(calls.filter((c) => c.path.startsWith("/v1/session"))).toEqual([]);
  });

  it("ACC-04@poc: sign-in, sign-up and the link pages keep no session (they send nothing for it)", async () => {
    const { client, calls } = fakeApi({});
    renderAt("#/login", client);
    fireEvent.pointerDown(document.body);
    await act(async () => {
      await Promise.resolve();
    });
    expect(calls).toEqual([]);
  });
});

describe("ACC-04@poc FR 1: the refresh survives leaving the page (NFR-01 FR 12, issue 2355)", () => {
  it("ACC-04@poc FR 1: only POST /v1/session/refresh is keepalive, so a reload does not drop the rotated token", async () => {
    const sent: { call: string; keepalive: boolean }[] = [];
    const client = createAuthClient((async (input: Request) => {
      const call = `${input.method} ${new URL(input.url).pathname}`;
      sent.push({ call, keepalive: input.keepalive });
      const reply = call === "POST /v1/session/refresh" ? REFRESHED : SESSION_OK;
      const { status, body } = reply as { status: number; body: unknown };
      return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch);
    renderAt("#/planning/goals", client);
    await waitFor(() => expect(sent.some((r) => r.call === "GET /v1/session")).toBe(true));
    await act(async () => {
      await Promise.resolve();
    });
    fireEvent.keyDown(document.body, { key: "a" });
    await waitFor(() => expect(sent.some((r) => r.call === "POST /v1/session/refresh")).toBe(true));
    expect(sent.filter((r) => r.keepalive).map((r) => r.call)).toEqual(["POST /v1/session/refresh"]);
    expect(sent.filter((r) => r.call === "GET /v1/session" && r.keepalive)).toEqual([]);
  });
});

describe("ACC-04@poc AC1: an inner page opened without a valid session (defect #2947)", () => {
  const NO_SESSION = problem(401, "UNAUTHENTICATED");
  const LIST = "#/money/transactions";
  const flush = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  /** A request of the page itself, outside the session routes. */
  const pageRequest = (client: ReturnType<typeof fakeApi>["client"]) =>
    act(async () => {
      await client.GET("/v1/profile");
    });
  /** An answer a test releases when it wants. */
  function held() {
    let release!: (reply: Reply) => void;
    const reply = new Promise<Reply>((resolve) => (release = resolve));
    return { handler: () => reply, release };
  }
  function expectPlainSignIn() {
    expect(heading()).toBe("Вхід");
    expect(window.location.hash).toBe("#/login");
    expect(screen.queryByText(/Сесію завершено/)).toBeNull();
  }

  for (const strict of [false, true])
    it(`ACC-04@poc AC1: no sign-in marker, the page's list answers 401 — «Вхід» opens with no reason, once${strict ? " (StrictMode)" : ""}`, async () => {
      localStorage.removeItem(SIGNED_IN_KEY);
      const { client, calls } = fakeApi({
        "GET /v1/session": NO_SESSION,
        "GET /v1/transactions": NO_SESSION,
        "GET /v1/profile": NO_SESSION,
      });
      renderAt(LIST, client, { strict });
      await waitFor(() => expectPlainSignIn());
      const n = calls.length;
      await flush();
      expect(calls.length).toBe(n);
      // The keeper's one confirmation, and the grid's own read of whose sort it is (transactions/sortStore.ts).
      if (!strict) expect(sessionReads(calls)).toBe(2);
      expect(refreshes(calls)).toBe(0);
      // A tab that never had a session tells the other tabs nothing.
      expect(localStorage.getItem(SESSION_END_KEY)).toBeNull();
    });

  it("ACC-04@poc AC1: a marker left over and no session — the page's own check opens «Вхід» without telling other tabs", async () => {
    const { client } = fakeApi({ "GET /v1/session": NO_SESSION });
    renderAt("#/planning/budget", client);
    await waitFor(() => expectPlainSignIn());
    expect(localStorage.getItem(SIGNED_IN_KEY)).toBeNull();
    expect(localStorage.getItem(SESSION_END_KEY)).toBeNull();
  });

  it("ACC-04@poc AC1: a tab that had a session and gets 401 opens «Вхід» and tells the other tabs", async () => {
    let gone = false;
    const { client } = fakeApi({
      "GET /v1/session": () => (gone ? NO_SESSION : SESSION_OK),
      "GET /v1/profile": () => (gone ? NO_SESSION : SESSION_OK),
    });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(heading()).toBe("Бюджет"));
    await flush();
    gone = true;
    await pageRequest(client);
    await waitFor(() => expectPlainSignIn());
    expect(JSON.parse(localStorage.getItem(SESSION_END_KEY)!)).toMatchObject({ reason: "expired" });
  });

  it("ACC-04@poc AC1: a 401 while the session is alive keeps the page; the next check waits for the gap", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const { client, calls } = fakeApi({ "GET /v1/session": SESSION_OK, "GET /v1/profile": NO_SESSION });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(sessionReads(calls)).toBe(1));
    await flush();
    await pageRequest(client);
    await flush();
    expect(sessionReads(calls)).toBe(1);
    expect(heading()).toBe("Бюджет");
    await act(async () => {
      vi.advanceTimersByTime(REFRESH_GAP_MS);
    });
    await waitFor(() => expect(sessionReads(calls)).toBe(2));
    expect(heading()).toBe("Бюджет");
  });

  it("ACC-04@poc AC1: many 401 answers at once give one confirmation", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const session = held();
    const { client, calls } = fakeApi({ "GET /v1/session": session.handler, "GET /v1/profile": NO_SESSION });
    renderAt("#/planning/budget", client);
    await waitFor(() => expect(heading()).toBe("Бюджет"));
    await act(async () => {
      await Promise.all([1, 2, 3, 4, 5].map(() => client.GET("/v1/profile")));
    });
    expect(sessionReads(calls)).toBe(1);
    await act(async () => session.release(NO_SESSION));
    await waitFor(() => expectPlainSignIn());
    expect(sessionReads(calls)).toBe(1);
  });

  it("ACC-04@poc AC1: no marker and the server says the session ended for idleness — «Вхід» gives that reason", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const { client } = fakeApi({ "GET /v1/session": ended("idle"), "GET /v1/transactions": ended("idle") });
    renderAt(LIST, client);
    await screen.findByText(/Сесію завершено через бездіяльність/);
    expect(heading()).toBe("Вхід");
  });

  it("ACC-04@poc AC1: a confirmation that cannot answer (network, 404, 503, 599) changes nothing", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const replies: (Reply | undefined)[] = [
      "network",
      problem(404, "NOT_FOUND"),
      problem(503, "MODULE_UNAVAILABLE"),
      { status: 599 },
    ];
    for (const reply of replies) {
      const { client, calls } = fakeApi({
        "GET /v1/session": reply!,
        "GET /v1/profile": NO_SESSION,
      });
      const view = renderAt("#/planning/budget", client);
      await waitFor(() => expect(sessionReads(calls)).toBe(1));
      await flush();
      expect(heading()).toBe("Бюджет");
      view.unmount();
      resetAuthState();
    }
  });

  it("ACC-04@poc AC1: a 401 that arrives before the page keeps the session is not lost", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    for (const strict of [false, true]) {
      const { client } = fakeApi({ "GET /v1/session": NO_SESSION, "GET /v1/profile": NO_SESSION });
      await client.GET("/v1/profile");
      // The page's own requests answer 599 here: only the earlier 401 can start the check.
      const { client: page } = fakeApi({ "GET /v1/session": NO_SESSION });
      const view = renderAt("#/planning/budget", page, { strict });
      await waitFor(() => expectPlainSignIn());
      view.unmount();
      resetAuthState();
    }
  });

  it("ACC-04@poc AC1: sign-in, sign-up, reset and «Це був не я» are not redirected; a wrong password checks nothing", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const { client, calls } = fakeApi({
      "POST /v1/sessions": problem(401, "INVALID_CREDENTIALS"),
      "GET /v1/profile": NO_SESSION,
    });
    for (const hash of ["#/signup", "#/password/reset", "#/not-me", "#/login"]) {
      const view = renderAt(hash, client);
      await pageRequest(client);
      await flush();
      expect(window.location.hash).toBe(hash);
      if (hash !== "#/login") view.unmount();
    }
    fireEvent.change(screen.getByRole("textbox", { name: /^Пошта/ }), {
      target: { value: "olena@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^Пароль/, { selector: "input" }), {
      target: { value: "wrong horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Увійти/ }));
    await screen.findByRole("alert");
    expect(window.location.hash).toBe("#/login");
    expect(calls.filter((c) => c.path === "/v1/session")).toEqual([]);
  });

  it("ACC-04@poc AC1: a late 401 of a request sent before signing in does not throw the person out", async () => {
    localStorage.removeItem(SIGNED_IN_KEY);
    const late = held();
    const { client, calls } = fakeApi({
      "GET /v1/profile": late.handler,
      "POST /v1/sessions": { status: 200, body: { status: "signed-in" } },
      "GET /v1/session": SESSION_OK,
    });
    renderAt("#/login", client);
    const early = client.GET("/v1/profile");
    fireEvent.change(screen.getByRole("textbox", { name: /^Пошта/ }), {
      target: { value: "olena@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^Пароль/, { selector: "input" }), {
      target: { value: "correct horse battery" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Увійти/ }));
    await waitFor(() => expect(window.location.hash).not.toContain("/login"));
    await waitFor(() => expect(sessionReads(calls)).toBe(1));
    await flush();
    const start = window.location.hash;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await act(async () => {
      late.release(NO_SESSION);
      await early;
    });
    await act(async () => {
      vi.advanceTimersByTime(REFRESH_GAP_MS);
    });
    await waitFor(() => expect(sessionReads(calls)).toBe(2));
    await flush();
    expect(window.location.hash).toBe(start);
  });
});
