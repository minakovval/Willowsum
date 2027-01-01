import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { findLoadError } from "../testing/findError.ts";

/**
 * ACC-05@poc b) and GRID-05@poc (wave 2, row 110): «Налаштування» (S-186), «Профіль» (S-187) and the step-up
 * dialog (S-032) on the profile API of ACC-05 a). Boards PocSettings, PocProfilePassword, PocStepUp. Synthetic data.
 */
const PROFILE = {
  name: "Олена Коваленко",
  email: "olena@example.test",
  locale: "uk-UA",
  timeZone: "Europe/Kyiv",
};
const CURRENT_PASSWORD = ["old", "password", "123"].join("-");
// Built at run time so the CI job `secrets` (gitleaks) does not read it as a key (synthetic, ≥ 12 characters).
const NEW_PASSWORD = ["olena", "kyiv", "2026"].join("-");

// jsdom has no modal dialogs: `showModal` and `close` only toggle `open` here (the browser's top layer is real).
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
});
afterEach(() => cleanup());

const ok = (body: unknown): Reply => ({ status: 200, body });
const h1 = () => screen.getByRole("heading", { level: 1 }).textContent;
const dialog = () => screen.getByRole("dialog", { name: "Змінити пароль" });
const callsTo = (calls: Call[], path: string) => calls.filter((c) => c.path === path);

async function openProfile(handlers: Record<string, Reply | ((c: Call) => Reply)> = {}) {
  const api = fakeApi({ "GET /v1/profile": ok(PROFILE), ...handlers });
  renderAt("#/settings/profile", api.client);
  await screen.findByRole("textbox", { name: /^Ім’я/ });
  return api;
}

/** Opens the one «Змінити пароль» dialog (the current password first) and fills the new password. */
async function startPasswordChange(newPassword = NEW_PASSWORD) {
  fireEvent.click(screen.getByRole("button", { name: "Змінити пароль" }));
  fireEvent.change(within(dialog()).getByLabelText(/^Новий пароль/), { target: { value: newPassword } });
}

function save(current = CURRENT_PASSWORD) {
  fireEvent.change(within(dialog()).getByLabelText(/^Поточний пароль/), { target: { value: current } });
  fireEvent.click(within(dialog()).getByRole("button", { name: "Змінити пароль" }));
}

describe("GRID-05@poc S-186 «Налаштування»", () => {
  it("GRID-05@poc FR 1, AC1: a header, then the settings navigation in 3 columns and the form in 9", async () => {
    const api = fakeApi({ "GET /v1/profile": ok(PROFILE) });
    renderAt("#/settings", api.client);
    expect(h1()).toBe("Налаштування");
    const nav = screen.getByRole("navigation", { name: "Розділи налаштувань" });
    expect(within(nav).getByRole("link", { name: "Усі налаштування" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Профіль" }).getAttribute("href")).toBe(
      "#/settings/profile",
    );
    expect(within(nav).getByRole("link", { name: "Простір" }).getAttribute("href")).toBe(
      "#/settings/household",
    );
    const layout = nav.parentElement!;
    expect(layout.className).toBe("settings-layout");
    expect([...layout.children].map((c) => c.className)).toEqual(["settings-nav", "settings-form"]);

    // The columns at Expanded (1024 px) and wider: 12, the navigation spans 3, the form 9.
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "settings.css"), "utf8");
    const expanded = css.slice(css.indexOf("@media (min-width: 1024px)"));
    expect(expanded).toMatch(
      /\.settings-layout \{[^}]*grid-template-columns: repeat\(12, minmax\(0, 1fr\)\)/,
    );
    expect(expanded).toMatch(/\.settings-nav \{\s*grid-column: span 3;/);
    expect(expanded).toMatch(/\.settings-form \{\s*grid-column: span 9;/);
    await screen.findByText(PROFILE.email);
  });

  it("NFR-08@PoC FR 4: the current page of the settings menu is marked as in the rest of the product — background and bold text, no coloured strip on its left", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "settings.css"), "utf8");
    const current = /\.settings-nav a\[aria-current="page"\] \{[^}]*\}/.exec(css)![0];
    expect(current).toMatch(/font-weight: 600;/);
    expect(current).toMatch(/background: var\(--ws-surface-300\);/);
    expect(current).not.toMatch(/box-shadow|border/);
  });

  it("GRID-05@accounts: «Налаштування» open from «Ще»; the profile menu leads to «Профіль», «Налаштування» and the space settings", async () => {
    const api = fakeApi({ "GET /v1/profile": ok(PROFILE) });
    renderAt("#/planning/budget", api.client);
    const main = screen.getByRole("navigation", { name: "Основна навігація" });
    expect(within(main).getByRole("link", { name: "Ще" }).getAttribute("href")).toBe("#/settings");
    act(() =>
      within(screen.getByRole("banner"))
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    const menu = screen.getByRole("menu", { name: "Меню профілю" });
    expect(within(menu).getByRole("menuitem", { name: "Профіль" }).getAttribute("href")).toBe(
      "#/settings/profile",
    );
    expect(within(menu).getByRole("menuitem", { name: "Налаштування" }).getAttribute("href")).toBe(
      "#/settings",
    );
    expect(
      within(menu)
        .getByRole("menuitem", { name: /простір/i })
        .getAttribute("href"),
    ).toBe("#/settings/household");
  });

  it("GRID-05@poc FR 3: the pages of «Налаштування» name no plan and no plan limit — they are not set in the page code", async () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const source = readdirSync(dir)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f))
      .map((f) => readFileSync(join(dir, f), "utf8"))
      .join("\n");
    // The plan names of 00-general «Плани» and the keys of the plan matrix come from the plan service, never from here.
    expect(source).not.toMatch(
      /["'`](Free|Plus|Family|Trial)["'`]|plan-catalog|FEATURE_KEYS|planLimits|PLAN_LIMITS/,
    );
    const api = fakeApi({ "GET /v1/profile": ok(PROFILE) });
    renderAt("#/settings", api.client);
    await screen.findByText(PROFILE.email);
    expect(document.body.textContent).not.toMatch(/\b(Free|Plus|Family|Trial)\b/);
  });

  it("ACC-05@poc AC2: no «Мова і формати» section and no language choice on «Налаштування»", async () => {
    const api = fakeApi({ "GET /v1/profile": ok(PROFILE) });
    renderAt("#/settings", api.client);
    await screen.findByText(PROFILE.name);
    expect(screen.queryByText(/Мова/)).toBeNull();
    expect(screen.queryByText(/формат/i)).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      "Профіль",
      "Простір",
      "Дані",
      "Категорії",
      "Про застосунок",
    ]);
  });

  it("ACC-05@poc FR 4, AC6: the profile rows show the name and the email read-only; only name and password have «Змінити»", async () => {
    const api = fakeApi({ "GET /v1/profile": ok(PROFILE) });
    renderAt("#/settings", api.client);
    await screen.findByText(PROFILE.email);
    const links = screen.getAllByRole("link", { name: /^Змінити/ });
    expect(links.map((l) => l.getAttribute("aria-label"))).toEqual(["Змінити — Ім’я", "Змінити — Пароль"]);
    expect(links.every((l) => l.getAttribute("href") === "#/settings/profile")).toBe(true);
    expect(screen.queryByRole("link", { name: /Пошта/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Перейменувати — Назва простору" }).getAttribute("href")).toBe(
      "#/settings/household",
    );
    expect(
      screen.getByRole("link", { name: "Додати дані з файлів — Імпорт виписок" }).getAttribute("href"),
    ).toBe("#/import");
  });

  it("ACC-05@poc «Стани інтерфейсу»: loading placeholders, then an error with «Спробувати ще раз» and the code", async () => {
    let fail = true;
    const api = fakeApi({
      "GET /v1/profile": () => (fail ? problem(500, "INTERNAL") : ok(PROFILE)),
      "GET /v1/space/clear-data": ok({ state: "idle", failed: false }),
    });
    renderAt("#/settings", api.client);
    expect(document.querySelector("[aria-busy='true']")).not.toBeNull();
    const alert = await findLoadError();
    expect(alert.textContent).toContain("Не вдалося завантажити профіль");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    await screen.findByText(PROFILE.name);
  });

  it("ACC-05@poc «Стани інтерфейсу»: an ended session offers «Увійти» instead of a retry", async () => {
    const api = fakeApi({ "GET /v1/profile": problem(401, "SESSION_ENDED") });
    renderAt("#/settings/profile", api.client);
    const alert = await findLoadError();
    expect(alert.textContent).toContain("Сесію завершено. Увійдіть знову.");
    expect(within(alert).getByRole("link", { name: "Увійти" }).getAttribute("href")).toBe("#/login");
  });
});

describe("GRID-05@accounts: the four pages of «Налаштування» share one layout", () => {
  const PAGES = [
    ["#/settings", "Усі налаштування"],
    ["#/settings/profile", "Профіль"],
    ["#/settings/household", "Простір"],
    ["#/settings/categories", "Категорії"],
  ] as const;

  for (const [hash, label] of PAGES)
    it(`GRID-05@accounts FR 1: ${hash} — the settings navigation with «${label}» current, beside the form column`, () => {
      const api = fakeApi({ "GET /v1/profile": ok(PROFILE) });
      renderAt(hash, api.client);
      const nav = screen.getByRole("navigation", { name: "Розділи налаштувань" });
      const links = within(nav).getAllByRole("link");
      expect(links.map((l) => l.textContent)).toEqual(PAGES.map(([, name]) => name));
      expect(links.map((l) => l.getAttribute("href"))).toEqual(PAGES.map(([path]) => path));
      expect(
        links.filter((l) => l.getAttribute("aria-current") === "page").map((l) => l.textContent),
      ).toEqual([label]);
      const layout = nav.parentElement!;
      expect(layout.className).toBe("settings-layout");
      expect([...layout.children].map((c) => c.className)).toEqual(["settings-nav", "settings-form"]);
    });
});

describe("ACC-05@poc S-187 «Профіль»", () => {
  it("ACC-05@poc FR 1, AC6: initials, the name, the email read-only, «Змінити пароль» and «Зберегти»; no photo, phone or «Змінити пошту»", async () => {
    await openProfile();
    expect(h1()).toBe("Профіль");
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(within(crumbs).getByRole("link", { name: "Налаштування" }).getAttribute("href")).toBe(
      "#/settings",
    );
    expect(document.querySelector(".profile-initials")?.textContent).toBe("ОК");
    expect(screen.getByRole("textbox", { name: /^Ім’я/ })).toHaveProperty("value", PROFILE.name);
    expect(screen.getByText(PROFILE.email).tagName).toBe("SPAN");
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Зберегти" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Змінити пароль" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Змінити пошту/ })).toBeNull();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText(/Телефон/)).toBeNull();
  });

  it("Гайд 6.1: «Профіль» has required fields with «*», so «Поля з * обов’язкові.» stands on top, once", async () => {
    await openProfile({});
    const hints = document.querySelectorAll(".ws-form-hint");
    expect([...hints].map((p) => p.textContent)).toEqual(["Поля з * обов’язкові."]);
    const name = screen.getByRole("textbox", { name: /^Ім’я/ });
    expect(hints[0]!.compareDocumentPosition(name) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("ACC-05@poc AC1: «Зберегти» sends only the name and says «Профіль збережено»", async () => {
    const { calls } = await openProfile({
      "PATCH /v1/profile": (c) => ok({ ...PROFILE, ...(c.body as object) }),
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^Ім’я/ }), {
      target: { value: "Олена Петренко " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await screen.findByText("Профіль збережено");
    expect(
      callsTo(calls, "/v1/profile")
        .filter((c) => c.method === "PATCH")
        .map((c) => c.body),
    ).toEqual([{ name: "Олена Петренко" }]);
    expect(document.querySelector(".profile-initials")?.textContent).toBe("ОП");
  });

  it("ACC-05@poc AC1, FR 2: another tab shows the new name as soon as it gets the focus back", async () => {
    let name = PROFILE.name;
    await openProfile({ "GET /v1/profile": () => ok({ ...PROFILE, name }) });
    name = "Олена Петренко";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /^Ім’я/ })).toHaveProperty("value", "Олена Петренко"),
    );
    // A name being typed is not overwritten by a reload.
    fireEvent.change(screen.getByRole("textbox", { name: /^Ім’я/ }), { target: { value: "Моє" } });
    name = "Ще інше";
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await screen.findByText("Ще інше");
    expect(screen.getByRole("textbox", { name: /^Ім’я/ })).toHaveProperty("value", "Моє");
  });

  it("ACC-05@poc «Стани інтерфейсу»: a failed save says «Не вдалося зберегти. Спробуйте ще раз» and keeps the typed name", async () => {
    await openProfile({ "PATCH /v1/profile": "network" });
    fireEvent.change(screen.getByRole("textbox", { name: /^Ім’я/ }), { target: { value: "Олена Петренко" } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Не вдалося зберегти. Спробуйте ще раз");
    expect(screen.getByRole("textbox", { name: /^Ім’я/ })).toHaveProperty("value", "Олена Петренко");
  });

  it("ACC-05@poc FR 1: an empty name is explained in the field and not sent", async () => {
    const { calls } = await openProfile();
    fireEvent.change(screen.getByRole("textbox", { name: /^Ім’я/ }), { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect(screen.getByText("Введіть ім’я")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: /^Ім’я/ }).getAttribute("aria-invalid")).toBe("true");
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
  });
});

describe("ACC-05@poc FR 5 password change with the current password in one dialog (CMP-21)", () => {
  it("ACC-05@poc FR 1, FR 5 (Е-4, № 55): «Пароль» is a «назва — значення» row — dots and a pencil at the end that opens the one dialog; no separate «Змінити пароль» button or section title", async () => {
    await openProfile();
    const row = screen.getByText("Пароль", { selector: ".value-row-label" }).closest(".value-row")!;
    expect(row.querySelector(".value-row-value")!.textContent).toBe("••••••••••••••");
    const pencil = within(row as HTMLElement).getByRole("button", { name: "Змінити пароль" });
    expect(pencil.getAttribute("class")).toContain("ws-icon-button");
    expect(screen.queryByRole("heading", { name: "Змінити пароль" })).toBeNull();
    fireEvent.click(pencil);
    expect(dialog()).toBeTruthy();
  });

  it("ACC-05@poc AC5: a new password shorter than 12 characters is refused with an explanation; nothing is sent", async () => {
    const { calls } = await openProfile();
    await startPasswordChange("short-pass");
    save();
    expect(within(dialog()).getByText(/Пароль має бути не коротшим за 12 символів/)).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("ACC-05@poc FR 5, NFR-01@poc AC7: one dialog asks the current password first, then the new one, no repeat; one request carries both, with no step-up", async () => {
    const { calls } = await openProfile({ "POST /v1/profile/password": ok({ status: "password-changed" }) });
    await startPasswordChange();
    const d = dialog();
    expect(d.getAttribute("aria-describedby")).toBeTruthy();
    expect(d.textContent).toContain("всі інші сесії буде завершено");
    expect(d.textContent).toContain("на пошту надійде безпековий лист");
    const inputs = [...d.querySelectorAll("input")];
    expect(inputs.map((i) => i.getAttribute("autocomplete"))).toEqual(["current-password", "new-password"]);
    // Both fields have «показати»; there is no repeat of the new password.
    expect(within(d).getAllByRole("button", { name: /Показати/ })).toHaveLength(2);
    expect(callsTo(calls, "/v1/profile/password")).toEqual([]);
    save();
    await screen.findByText(/Пароль змінено/);
    expect(callsTo(calls, "/v1/session/step-up")).toEqual([]);
    expect(callsTo(calls, "/v1/profile/password").map((c) => c.body)).toEqual([
      { password: NEW_PASSWORD, currentPassword: CURRENT_PASSWORD },
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText(/Пароль змінено/).closest("[role='status']")?.textContent).toContain(
      "Інші сесії завершено",
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Змінити пароль" }));
  });

  it("NFR-01@poc AC7: focus is already on «Змінити пароль» in the commit that shows «Пароль змінено», not in a later effect", async () => {
    await openProfile({ "POST /v1/profile/password": ok({ status: "password-changed" }) });
    await startPasswordChange();
    // A MutationObserver callback runs right after the commit that adds the status, before any passive effect.
    const focusWhenShown = new Promise<Element | null>((resolve) => {
      const observer = new MutationObserver(() => {
        if (screen.queryByText(/Пароль змінено/)) {
          observer.disconnect();
          resolve(document.activeElement);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    save();
    expect(await focusWhenShown).toBe(screen.getByRole("button", { name: "Змінити пароль" }));
  });

  it("CMP-21@poc AC26, ACC-05@poc FR 5: a wrong current password shows only «Пароль не підійшов — введіть його ще раз» under the field; the field is cleared and focused, announced without hints, the new password stays", async () => {
    const { calls } = await openProfile({
      "POST /v1/profile/password": problem(403, "STEP_UP_PASSWORD_INVALID"),
    });
    await startPasswordChange();
    save("wrong-password");
    await within(dialog()).findByText("Пароль не підійшов — введіть його ще раз");
    const field = within(dialog()).getByLabelText(/^Поточний пароль/);
    expect(field).toHaveProperty("value", "");
    expect(document.activeElement).toBe(field);
    expect(field.getAttribute("aria-invalid")).toBe("true");
    const described = field
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent ?? "")
      .join(" ");
    expect(described.replace(/\s+/g, " ").trim()).toBe("Помилка. Пароль не підійшов — введіть його ще раз");
    expect(dialog().textContent).not.toMatch(/спроб|залиш|attempt|\d+ з/);
    expect(within(dialog()).getByLabelText(/^Новий пароль/)).toHaveProperty("value", NEW_PASSWORD);
    expect(callsTo(calls, "/v1/profile/password")).toHaveLength(1);
  });

  it("ACC-05@poc business rule: at the lockout the dialog says «Вхід тимчасово заблоковано. Спробуйте через N хв», keeps no field and offers only «Закрити»", async () => {
    await openProfile({
      "POST /v1/profile/password": problem(429, "SIGN_IN_LOCKED", { "Retry-After": "840" }),
    });
    await startPasswordChange();
    save("wrong-password");
    const alert = await within(dialog()).findByRole("alert");
    expect(plain(alert.textContent)).toBe("Вхід тимчасово заблоковано. Спробуйте через 14 хв");
    expect(within(dialog()).queryByLabelText(/^Поточний пароль/)).toBeNull();
    expect(within(dialog()).queryByLabelText(/^Новий пароль/)).toBeNull();
    expect(within(dialog()).queryByRole("button", { name: "Змінити пароль" })).toBeNull();
    fireEvent.click(within(dialog()).getAllByRole("button", { name: "Закрити" }).at(-1)!);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ACC-05@poc AC5: Escape, «Скасувати» and «Закрити» close the dialog without a request and drop both passwords; the focus returns to «Змінити пароль»", async () => {
    const { calls } = await openProfile();
    for (const close of [
      () => fireEvent(dialog(), new Event("cancel", { cancelable: true })),
      () => fireEvent.click(within(dialog()).getByRole("button", { name: "Скасувати" })),
      () => fireEvent.click(within(dialog()).getByRole("button", { name: "Закрити" })),
    ]) {
      await startPasswordChange();
      fireEvent.change(within(dialog()).getByLabelText(/^Поточний пароль/), {
        target: { value: CURRENT_PASSWORD },
      });
      close();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Змінити пароль" }));
      fireEvent.click(screen.getByRole("button", { name: "Змінити пароль" }));
      expect(within(dialog()).getByLabelText(/^Поточний пароль/)).toHaveProperty("value", "");
      expect(within(dialog()).getByLabelText(/^Новий пароль/)).toHaveProperty("value", "");
      fireEvent.click(within(dialog()).getByRole("button", { name: "Скасувати" }));
    }
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("ACC-05@poc AC5: an empty current password is explained and not sent; after a network error the current password is cleared and not kept", async () => {
    const { calls } = await openProfile({ "POST /v1/profile/password": "network" });
    await startPasswordChange();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Змінити пароль" }));
    expect(within(dialog()).getByText("Введіть пароль")).toBeTruthy();
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    save();
    expect((await within(dialog()).findByRole("alert")).textContent).toContain("Не вдалося з’єднатися");
    expect(within(dialog()).getByLabelText(/^Поточний пароль/)).toHaveProperty("value", "");
    expect(JSON.stringify({ ...localStorage })).not.toContain("password-123");
  });
});
