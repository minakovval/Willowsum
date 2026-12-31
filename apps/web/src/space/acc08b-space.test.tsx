import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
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
 * ACC-08@poc b) / ACC-06@poc b) — «Налаштування → Простір» (S-200, canvas PocSettingsSpace) on `GET` and `PATCH
 * /v1/space`: the space's name with renaming, and the reporting currency, read only. Synthetic data only.
 */
const SPACE = { name: "Родина Коваль", dataRegion: "eu", reportingCurrency: "EUR" };
const PATH = "#/settings/household";

function api(over: Record<string, Reply | ((call: Call) => Reply | Promise<Reply>)> = {}) {
  return fakeApi({
    "GET /v1/space": { status: 200, body: SPACE },
    "PATCH /v1/space": (call) => ({
      status: 200,
      body: { ...SPACE, name: (call.body as { name: string }).name.trim() },
    }),
    ...over,
  });
}

/** A reply that waits until the test lets it go. */
function held(reply: Reply) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  return { handler: () => gate.then(() => reply), release };
}

/** Opens «Змінити назву простору» with the pencil at the end of the name row and gives its one field. */
const nameField = async () => {
  const pencil = await screen.findByRole("button", { name: "Змінити назву простору" });
  pencil.focus(); // a click focuses the button: the dialog returns the focus to it
  fireEvent.click(pencil);
  return screen.findByRole("textbox", { name: /Назва простору/ });
};
const dialog = () => screen.getByRole("dialog", { name: "Змінити назву простору" });
const save = () => within(dialog()).getByRole("button", { name: "Змінити назву" });
const profile = () =>
  within(screen.getByRole("banner")).getByRole("button", {
    name: /Меню профілю/,
  });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

/** «Не зберігати» of the unsaved question named `title`. */
const discard = (title: string) =>
  fireEvent.click(
    within(screen.getByRole("alertdialog", { name: title })).getByRole("button", { name: "Не зберігати" }),
  );

describe("ACC-08@poc S-200 «Простір»", () => {
  it("ACC-08@poc FR 5: «Налаштування → Простір» has the breadcrumbs, the heading, the name row with a pencil and the one name field of its dialog, filled in", async () => {
    renderAt(PATH, api().client);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Простір");
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(within(crumbs).getByRole("link", { name: "Налаштування" }).getAttribute("href")).toBe(
      "#/settings",
    );
    expect(within(crumbs).getByText("Простір").getAttribute("aria-current")).toBe("page");
    // Е-4: the name is a «назва — значення» row (no field until the pencil is pressed), the pencil names the dialog.
    const main = within(await screen.findByRole("main"));
    expect(await main.findByText("Родина Коваль")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(main.getByText("Бачите лише ви")).toBeTruthy();
    const field = (await nameField()) as HTMLInputElement;
    expect(field.value).toBe("Родина Коваль");
    expect(field.getAttribute("aria-required")).toBe("true");
    // The hint with the length rule and the counter is the field's description.
    const hint = document.getElementById(field.getAttribute("aria-describedby")!)!;
    expect(plain(hint.textContent)).toBe("Від 1 до 60 символів · 13/60. Зміну записуємо в журнал дій.");
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    expect(document.title).toContain("Простір");
  });

  it("ACC-08@poc FR 5: «Налаштування» from the profile menu leads to «Простір»", () => {
    renderAt("#/settings", api().client);
    const link = within(screen.getByRole("main")).getByRole("link", { name: /Простір/ });
    expect(link.getAttribute("href")).toBe(PATH);
  });

  it("ACC-08@poc AC5: «Родина Коваль» → «Коваль і батьки»: saved, the field and the profile show the new name", async () => {
    const { client, calls } = api();
    renderAt(PATH, client);
    const field = await nameField();
    await waitFor(() => expect(profile().textContent).toContain("Родина Коваль"));
    fireEvent.change(field, { target: { value: "Коваль і батьки" } });
    expect(document.getElementById(field.getAttribute("aria-describedby")!)!.textContent).toContain("15/60");
    fireEvent.click(save());
    expect(await screen.findByText("Назву збережено")).toBeTruthy();
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([
      expect.objectContaining({ path: "/v1/space", body: { name: "Коваль і батьки" } }),
    ]);
    expect((field as HTMLInputElement).value).toBe("Коваль і батьки");
    expect(profile().textContent).toContain("Коваль і батьки");
  });

  it("ACC-08@poc AC5: an empty name, or one of invisible characters only, is not saved; the field says why and takes focus", async () => {
    const { client, calls } = api();
    renderAt(PATH, client);
    const field = await nameField();
    for (const value of ["", "   ", "​⁠"]) {
      fireEvent.change(field, { target: { value } });
      fireEvent.click(save());
      await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
      const error = document.getElementById(field.getAttribute("aria-describedby")!)!;
      expect(error.textContent).toContain("Помилка. Введіть назву простору.");
      await waitFor(() => expect(document.activeElement).toBe(field));
    }
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("ACC-08@poc AC5: over 60 characters is not saved; exactly 60 (an emoji counts as one) is", async () => {
    const { client, calls } = api();
    renderAt(PATH, client);
    const field = await nameField();
    fireEvent.change(field, { target: { value: "а".repeat(61) } });
    fireEvent.click(save());
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    expect(screen.getByText("Назва довша за 60 символів.")).toBeTruthy();
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);

    const sixty = `${"а".repeat(59)}🏡`;
    fireEvent.change(field, { target: { value: sixty } });
    expect(field.getAttribute("aria-invalid")).toBeNull();
    expect(document.getElementById(field.getAttribute("aria-describedby")!)!.textContent).toContain("60/60");
    fireEvent.click(save());
    expect(await screen.findByText("Назву збережено")).toBeTruthy();
    expect(calls.filter((c) => c.method === "PATCH").map((c) => c.body)).toEqual([{ name: sixty }]);
  });

  it("ACC-08@poc AC5: a name the server refuses (400) is not saved: the field says why, the profile keeps the old name", async () => {
    renderAt(PATH, api({ "PATCH /v1/space": problem(400, "VALIDATION_FAILED") }).client);
    const field = await nameField();
    await waitFor(() => expect(profile().textContent).toContain("Родина Коваль"));
    fireEvent.change(field, { target: { value: "Рядок другий" } });
    fireEvent.click(save());
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    expect(screen.getByText("Назва має бути від 1 до 60 символів в одному рядку.")).toBeTruthy();
    expect(profile().textContent).toContain("Родина Коваль");
    expect(screen.queryByText("Назву збережено")).toBeNull();
  });

  it("ACC-08@poc FR 5: a failed save says «Не вдалося зберегти назву простору…» with the code; nothing changes", async () => {
    renderAt(PATH, api({ "PATCH /v1/space": problem(500, "INTERNAL") }).client);
    const field = (await nameField()) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Коваль і батьки" } });
    fireEvent.click(save());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(
      "Не вдалося зберегти назву простору: причина на нашому боці. Спробуйте ще раз",
    );
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    // The typed name stays for another try; the space keeps its name.
    expect(field.value).toBe("Коваль і батьки");
    expect(profile().textContent).toContain("Родина Коваль");
  });

  it("ACC-08@poc FR 5: no connection on save says so; «Скасувати» closes the dialog, returns the focus to the pencil and brings the saved name back on reopening", async () => {
    renderAt(PATH, api({ "PATCH /v1/space": "network" }).client);
    const field = (await nameField()) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.click(save());
    await waitFor(() => expect(field.getAttribute("aria-invalid")).toBe("true"));
    // CMP-21@ds FR 6: the typed name cannot be saved, so leaving it is asked first.
    fireEvent.click(within(dialog()).getByRole("button", { name: "Скасувати" }));
    discard("Вийти без збереження?");
    expect(screen.queryByRole("dialog")).toBeNull();
    const pencil = screen.getByRole("button", { name: "Змінити назву простору" });
    expect(document.activeElement).toBe(pencil);
    const again = (await nameField()) as HTMLInputElement;
    expect(again.value).toBe("Родина Коваль");
    expect(again.getAttribute("aria-invalid")).toBeNull();
    fireEvent.change(again, { target: { value: "Інша назва" } });
    fireEvent.click(save());
    expect((await within(dialog()).findByRole("alert")).textContent).toContain(
      "Не вдалося з’єднатися. Спробуйте ще раз",
    );
    // The dialog stays open with the typed name for another try.
    expect((screen.getByRole("textbox", { name: /Назва простору/ }) as HTMLInputElement).value).toBe(
      "Інша назва",
    );
    fireEvent.click(within(dialog()).getByRole("button", { name: "Скасувати" }));
    discard("Зберегти зміни?");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(within(screen.getByRole("main")).getByText("Родина Коваль")).toBeTruthy();
  });

  it("CMP-21@ds FR 6: Esc on a changed space name asks; «Зберегти» of the question saves it", async () => {
    const { client, calls } = api({
      "PATCH /v1/space": { status: 200, body: { ...SPACE, name: "Коваль і батьки" } },
    });
    renderAt(PATH, client);
    const field = await nameField();
    fireEvent.change(field, { target: { value: "Коваль і батьки" } });
    fireEvent.keyDown(dialog(), { key: "Escape" });
    const question = screen.getByRole("alertdialog", { name: "Зберегти зміни?" });
    expect(question.textContent).toContain("Назву простору не збережено.");
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(0);
    fireEvent.click(within(question).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ACC-08@poc FR 5: while saving the main action is inactive and a second press or Enter sends nothing more", async () => {
    const gate = held({ status: 200, body: { ...SPACE, name: "Коваль і батьки" } });
    const { client, calls } = api({ "PATCH /v1/space": gate.handler });
    renderAt(PATH, client);
    const field = await nameField();
    fireEvent.change(field, { target: { value: "Коваль і батьки" } });
    // Enter in the field submits the form (keyboard).
    fireEvent.submit(field.closest("form")!);
    const submit = await within(dialog()).findByRole("button", { name: "Зберігаємо…" });
    expect(submit.getAttribute("aria-busy")).toBe("true");
    expect(within(dialog()).getByRole("button", { name: "Скасувати" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    fireEvent.click(submit);
    fireEvent.submit(field.closest("form")!);
    await act(async () => {
      gate.release();
      await Promise.resolve();
    });
    expect(await screen.findByText("Назву збережено")).toBeTruthy();
    expect(calls.filter((c) => c.method === "PATCH")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Змінити назву простору" }));
  });

  it("ACC-08@poc FR 5: loading shows the skeleton of the settings, not an empty or stale field", async () => {
    const gate = held({ status: 200, body: SPACE });
    renderAt(PATH, api({ "GET /v1/space": gate.handler }).client);
    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    await act(async () => {
      gate.release();
      await Promise.resolve();
    });
    expect(await nameField()).toBeTruthy();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });

  it("ACC-08@poc FR 5: a failed load shows «✕ Помилка», what failed, «Спробувати ще раз» and «Код: …»; retry loads it", async () => {
    let fail = true;
    const { client } = api({
      "GET /v1/space": () => (fail ? problem(500, "INTERNAL") : { status: 200, body: SPACE }),
    });
    renderAt(PATH, client);
    const alert = await findLoadError();
    expect(alert.textContent).toContain("✕ Помилка");
    expect(alert.textContent).toContain("Не вдалося завантажити налаштування простору.");
    expect(alert.textContent).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    expect(((await nameField()) as HTMLInputElement).value).toBe("Родина Коваль");
  });

  it("ACC-08@poc FR 5: with the function switched off (404, 503) the page is the empty page of a function not there", async () => {
    for (const reply of [problem(404, "NOT_FOUND"), problem(503, "MODULE_UNAVAILABLE")]) {
      const { unmount } = renderAt(PATH, api({ "GET /v1/space": reply }).client);
      expect(await screen.findByText("Тут поки нічого немає")).toBeTruthy();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
      unmount();
    }
  });
});

describe("ACC-08@poc the space in the profile", () => {
  it("ACC-08@poc FR 2: the profile in the shell shows the space's name", async () => {
    renderAt("#/planning/budget", api().client);
    await waitFor(() => expect(profile().textContent).toContain("Родина Коваль"));
  });

  it("ACC-08@poc AC2: the profile menu has no space switcher and no «Створити простір»", async () => {
    renderAt("#/planning/budget", api().client);
    await waitFor(() => expect(profile().textContent).toContain("Родина Коваль"));
    act(() => profile().click());
    const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
    // The current space is named under «Простори» (UX-09@ds FR 18); there is nothing to switch to or create.
    expect(items.map((i) => i.querySelector(".ws-menu-label")?.textContent)).toEqual([
      "Профіль",
      "Налаштування",
      "Родина Коваль",
      "Учасники",
      "Довідка і підтримка",
      "Вийти",
    ]);
    const current = items.filter((i) => i.getAttribute("aria-current") === "true");
    expect(current.map((i) => i.querySelector(".ws-menu-label")?.textContent)).toEqual(["Родина Коваль"]);
    expect(screen.queryByText(/Створити простір|Перемкнути простір/)).toBeNull();
  });
});

describe("ACC-06@poc reporting currency on S-200", () => {
  it("ACC-06@poc FR 1, AC1: the reporting currency is a row without a pencil: «EUR» and the explanation under it, no «не змінюється»; no control chooses it", async () => {
    renderAt(PATH, api().client);
    const value = (await screen.findByText("Валюта звітності")).closest(".value-row")!;
    expect(value.querySelector(".value-row-value")!.textContent).toBe(
      "EURУсі суми й підсумки рахуються в євро. Вибрати іншу валюту можна буде в наступних версіях.",
    );
    expect(within(value as HTMLElement).queryByRole("button")).toBeNull();
    expect(within(value as HTMLElement).queryByRole("combobox")).toBeNull();
    expect(within(value as HTMLElement).queryByRole("textbox")).toBeNull();
    expect(document.body.textContent).not.toMatch(/не змінюється|ніколи/);
  });

  it("ACC-06@poc Е-5: name and currency are two rows of one card in one grid, with no card titles in capitals", async () => {
    renderAt(PATH, api().client);
    await screen.findByText("Валюта звітності");
    const card = screen.getByRole("region", { name: "Простір" });
    expect([...card.querySelectorAll(".value-row-label")].map((n) => n.textContent)).toEqual([
      "Назва простору",
      "Валюта звітності",
    ]);
    expect(card.querySelectorAll("h2")).toHaveLength(0);
    expect(document.querySelectorAll(".ws-card")).toHaveLength(1);
  });

  it("ACC-06@poc AC2: with the locale uk-UA the space reports in EUR and offers no choice of currency anywhere on S-200", async () => {
    const { client, calls } = api();
    renderAt(PATH, client);
    await nameField();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByText(/UAH|гривн/i)).toBeNull();
    fireEvent.change(await nameField(), { target: { value: "Коваль і батьки" } });
    fireEvent.click(save());
    await screen.findByText("Назву збережено");
    // A rename sends the name only; the currency is never part of it.
    expect(calls.find((c) => c.method === "PATCH")!.body).toEqual({ name: "Коваль і батьки" });
    expect(screen.getByText("Валюта звітності").closest(".value-row")!.textContent).toContain("EUR");
  });
});

describe("ACC-08@poc the space in the profile after signing in", () => {
  it("ACC-08@poc FR 2: a shell seen signed out, then sign-in in the same tab — the profile shows the space's name", async () => {
    let signedIn = false;
    const { client } = api({
      "GET /v1/space": () => (signedIn ? { status: 200, body: SPACE } : problem(401, "UNAUTHENTICATED")),
    });
    renderAt("#/planning/budget", client);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    await act(async () => {
      window.location.hash = "#/login";
      await new Promise((r) => setTimeout(r, 20));
    });
    signedIn = true;
    await act(async () => {
      window.location.hash = "#/planning/budget";
      await new Promise((r) => setTimeout(r, 20));
    });
    await waitFor(() => expect(profile().textContent).toContain("Родина Коваль"));
  });
});
