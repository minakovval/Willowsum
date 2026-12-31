import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";

/**
 * Security review of PR #364 (ACC-05@poc FR 5; NFR-01@poc FR 12, AC7, AC8): the step-up confirmation and both
 * passwords live only in memory — never in localStorage, sessionStorage, the URL, the console or an error text.
 * Synthetic values, built at run time so no secret-shaped literal is in the file.
 */
const CURRENT = ["synthetic", "current", "value", "1"].join("-");
const NEW_ONE = ["synthetic", "new", "value", "22"].join("-");
const PROFILE = {
  name: "Олена Коваленко",
  email: "olena@example.test",
  locale: "uk-UA",
  timeZone: "Europe/Kyiv",
};
const SECRETS = [CURRENT, NEW_ONE];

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
  installMatchMedia({ width: 1280 });
  resetAuthState();
  localStorage.clear();
  sessionStorage.clear();
  consoleLines.length = 0;
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation((...a: unknown[]) => {
      consoleLines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    });
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const ok = (body: unknown): Reply => ({ status: 200, body });
const dialog = () => screen.getByRole("dialog", { name: "Змінити пароль" });

function expectNoSecretOutsideMemory() {
  const places = {
    localStorage: JSON.stringify({ ...localStorage }),
    sessionStorage: JSON.stringify({ ...sessionStorage }),
    url: window.location.href + " " + document.referrer,
    cookie: document.cookie,
    console: consoleLines.join("\n"),
    // What the user sees, and what is in the DOM attributes (a token must not be written into the page).
    page: document.body.outerHTML.replace(/value="[^"]*"/g, ""),
  };
  for (const [where, text] of Object.entries(places)) {
    for (const s of SECRETS) expect(text.includes(s), `${where} holds a secret`).toBe(false);
  }
}

async function openAndChange(handlers: Record<string, Reply | ((c: Call) => Reply)>) {
  const api = fakeApi({ "GET /v1/profile": ok(PROFILE), ...handlers });
  renderAt("#/settings/profile", api.client);
  await screen.findByRole("textbox", { name: /^Ім’я/ });
  fireEvent.click(screen.getByRole("button", { name: "Змінити пароль" }));
  fireEvent.change(within(dialog()).getByLabelText(/^Новий пароль/), { target: { value: NEW_ONE } });
  return api;
}
function confirm() {
  fireEvent.change(within(dialog()).getByLabelText(/^Поточний пароль/), { target: { value: CURRENT } });
  fireEvent.click(within(dialog()).getByRole("button", { name: "Змінити пароль" }));
}

describe("PR #364 security (ACC-05@poc FR 5; NFR-01@poc FR 12): both passwords stay in memory", () => {
  it("NFR-01@poc AC7: after a successful change no password is in storage, the URL, the console or the page; none travels in a URL", async () => {
    const { calls } = await openAndChange({
      "POST /v1/profile/password": ok({ status: "password-changed" }),
    });
    confirm();
    await screen.findByText(/Пароль змінено/);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toContain("POST /v1/profile/password");
    for (const c of calls) for (const sec of SECRETS) expect(c.path.includes(sec)).toBe(false);
    expectNoSecretOutsideMemory();
  });

  it("ACC-05@poc FR 5: after a wrong current password the field is cleared, nothing is stored and the new password is not re-sent until «Зберегти пароль»", async () => {
    const { calls } = await openAndChange({
      "POST /v1/profile/password": problem(403, "STEP_UP_PASSWORD_INVALID"),
    });
    confirm();
    await within(dialog()).findByText("Пароль не підійшов — введіть його ще раз");
    expect(within(dialog()).getByLabelText(/^Поточний пароль/)).toHaveProperty("value", "");
    expectNoSecretOutsideMemory();
    expect(calls.filter((c) => c.path === "/v1/profile/password")).toHaveLength(1);
  });

  it("ACC-05@poc FR 5: the password change uses no step-up confirmation: nothing is requested from /v1/session/step-up", async () => {
    const { calls } = await openAndChange({
      "POST /v1/profile/password": ok({ status: "password-changed" }),
    });
    confirm();
    await screen.findByText(/Пароль змінено/);
    expect(calls.filter((c) => c.path === "/v1/session/step-up")).toEqual([]);
  });

  it("an error answer that echoes a password is never shown: only the general text and the code", async () => {
    const echo = (status: number, code: string): Reply => {
      const r = problem(status, code) as Exclude<Reply, "network">;
      return {
        ...r,
        body: { ...(r.body as object), title: `${code} ${CURRENT}`, detail: `${NEW_ONE}` },
      };
    };
    await openAndChange({ "POST /v1/profile/password": echo(500, "INTERNAL") });
    confirm();
    await screen.findByRole("alert");
    expectNoSecretOutsideMemory();
  });
});
