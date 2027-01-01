import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";

/**
 * GRID-05@poc S-186, ux-guide 9.4: a change of one value in a row is a pencil, on «Загальне» as on «Профіль» and
 * «Простір»; an action of another kind keeps its word. Synthetic data.
 */
const PROFILE = {
  name: "Олена Коваленко",
  email: "olena@example.test",
  locale: "uk-UA",
  timeZone: "Europe/Kyiv",
};
const PENCILS = [
  ["Змінити — Ім’я", "#/settings/profile"],
  ["Змінити — Пароль", "#/settings/profile"],
  ["Перейменувати — Назва простору", "#/settings/household"],
] as const;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(() => cleanup());

const ok = (body: unknown): Reply => ({ status: 200, body });
async function open(handlers: Record<string, Reply> = {}) {
  renderAt("#/settings", fakeApi({ "GET /v1/profile": ok(PROFILE), ...handlers }).client);
  await screen.findByText(PROFILE.email);
}
const link = (name: string) => screen.getByRole("link", { name });

describe("GRID-05@poc S-186 «Налаштування», guide 9.4: pencils in the rows", () => {
  it("GRID-05@poc FR 1: the three links show an icon and no word, keep their name and address, and have a tooltip", async () => {
    await open();
    for (const [name, href] of PENCILS) {
      const a = link(name);
      expect(a.tagName).toBe("A");
      expect(a.getAttribute("href")).toBe(href);
      expect(a.classList.contains("ws-icon-button")).toBe(true);
      expect(a.textContent).toBe("");
      expect(a.querySelector("svg")).not.toBeNull();
      act(() => fireEvent.focus(a));
      expect(screen.getByRole("tooltip").textContent).toBe(name);
      act(() => fireEvent.blur(a));
    }
  });

  it("GRID-05@poc FR 1: while the data is being cleared the pencil of the space's name is inactive", async () => {
    await open({ "GET /v1/space/clear-data": ok({ state: "running", failed: false }) });
    await screen.findByText(/Очищення триває/);
    const pencil = link("Перейменувати — Назва простору");
    expect(pencil.getAttribute("aria-disabled")).toBe("true");
    expect(pencil.getAttribute("href")).toBeNull();
    expect(pencil.classList.contains("ws-icon-button")).toBe(true);
    expect(pencil.querySelector("svg")).not.toBeNull();
    expect(pencil.textContent).toBe("");
  });

  it("GRID-05@poc FR 1: «Додати дані з файлів» and «Налаштувати» keep their words", async () => {
    await open();
    expect(link("Додати дані з файлів — Імпорт виписок").textContent).toBe("Додати дані з файлів");
    expect(screen.getByRole("link", { name: /^Налаштувати/ }).textContent).toBe("Налаштувати");
  });
});
