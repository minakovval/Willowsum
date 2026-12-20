import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, screen, within } from "@testing-library/react";
import { colors, THEME_ATTRIBUTE, THEME_STORAGE_KEY } from "@willowsum/ui";
import { installMatchMedia, setViewport } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";

/**
 * Release ds, row E1 (owner answer Q-100 а, board DSP01 «Профіль · Вигляд»): the theme switch lives in the card
 * «Вигляд» on «Профіль» (ACC-05@ds FR 7, AC16, AC17), not in the profile menu (DS-11@ds FR 12, AC6). The theme
 * itself: one root attribute (FR 5), set before the first paint by `public/theme-init.js` (FR 7), light in print
 * (EC2), the values of FR 1. Synthetic data.
 */
const PROFILE = {
  name: "Олена Синтетична",
  email: "olena@example.test",
  locale: "uk-UA",
  timeZone: "Europe/Kyiv",
};
const ok = (body: unknown): Reply => ({ status: 200, body });
const root = document.documentElement;
const webRoot = process.cwd();
const uiStyles = join(webRoot, "..", "..", "packages", "ui", "src", "styles");
const tokensCss = readFileSync(join(uiStyles, "tokens.css"), "utf8");

async function openProfile() {
  const api = fakeApi({ "GET /v1/profile": ok(PROFILE) });
  renderAt("#/settings/profile", api.client);
  await screen.findByRole("textbox", { name: /^Ім’я/ });
  return api;
}
const appearance = () => screen.getByRole("region", { name: "Вигляд" });
const option = (name: string) => within(appearance()).getByRole<HTMLInputElement>("radio", { name });

beforeEach(() => {
  installMatchMedia({ width: 1280, dark: false });
  resetAuthState();
  localStorage.removeItem(THEME_STORAGE_KEY);
  root.removeAttribute(THEME_ATTRIBUTE);
});
afterEach(() => {
  cleanup();
  root.removeAttribute(THEME_ATTRIBUTE);
  localStorage.removeItem(THEME_STORAGE_KEY);
});

describe("ACC-05@ds «Вигляд» on «Профіль»", () => {
  it("ACC-05@ds FR 7, AC16 / DS-11@ds FR 3: «Вигляд» is a card of «Профіль» with the hint and the switch «Світла», «Темна», «Як у системі»; the current option is chosen", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    await openProfile();
    const card = appearance();
    expect(within(card).getByRole("heading", { level: 2 }).textContent).toBe("Вигляд");
    expect(within(card).getByText("Тема змінюється одразу і зберігається на цьому пристрої.")).toBeTruthy();
    const group = within(card).getByRole("radiogroup", { name: "Тема" });
    const radios = within(group).getAllByRole<HTMLInputElement>("radio");
    expect(radios.map((r) => r.labels?.[0]?.textContent)).toEqual(["Світла", "Темна", "Як у системі"]);
    expect(radios.map((r) => r.checked)).toEqual([false, true, false]);
    // The third card, under «Пароль» (board DSP01).
    const cards = [...document.querySelectorAll(".profile-page > .ws-card")];
    expect(cards.indexOf(card)).toBe(cards.length - 1);
    expect(cards.indexOf(card)).toBeGreaterThan(
      cards.indexOf(screen.getByRole("region", { name: "Пароль" })),
    );
  });

  it("ACC-05@ds FR 7 / DS-11@ds FR 2: with no choice made, «Як у системі» is chosen", async () => {
    await openProfile();
    expect(option("Як у системі").checked).toBe(true);
    expect(root.hasAttribute(THEME_ATTRIBUTE)).toBe(false);
  });

  it("ACC-05@ds AC17 / DS-11@ds FR 11: «Світла» → «Темна» turns the page dark at once, with no «Зберегти» and no request", async () => {
    localStorage.setItem(THEME_STORAGE_KEY, "light");
    const api = await openProfile();
    const before = api.calls.length;
    const page = screen.getByRole("heading", { level: 1 });
    act(() => option("Темна").click());
    expect(root.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(api.calls.length).toBe(before);
    expect(screen.queryByText("Профіль збережено")).toBeNull();
    // The same page, not a reload: the heading element is still the one rendered before.
    expect(screen.getByRole("heading", { level: 1 })).toBe(page);
  });

  it("DS-11@ds AC2: «Світла» chosen in «Вигляд» stays light when the device turns dark", async () => {
    await openProfile();
    act(() => option("Світла").click());
    act(() => setViewport({ dark: true }));
    expect(root.getAttribute(THEME_ATTRIBUTE)).toBe("light");
    expect(option("Світла").checked).toBe(true);
  });

  it("DS-11@ds FR 12, AC6: the profile menu has no theme switch; «Вигляд» on «Профіль» has it", async () => {
    await openProfile();
    const sidebar = screen.getByRole("navigation", { name: "Основна навігація" });
    act(() =>
      within(sidebar)
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    const menu = screen.getByRole("menu", { name: "Меню профілю" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Налаштування", "Вийти"]);
    expect(within(menu).queryByRole("radio")).toBeNull();
    expect(within(menu).queryByText(/Тема|Світла|Темна|Як у системі/)).toBeNull();
    expect(within(appearance()).getByRole("radiogroup", { name: "Тема" })).toBeTruthy();
  });
});

describe("DS-11@ds theme stylesheet and pre-paint script", () => {
  const block = (selector: string) => {
    const at = tokensCss.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return tokensCss.slice(at, tokensCss.indexOf("}", at));
  };

  it("DS-11@ds FR 1: light — paper surface-100 with white cards (surface-200); dark — deep navy with lighter cards; the values are the ones FR 1 names", () => {
    // The four values in the order FR 1 of the view gives them: light page, light card, dark page, dark card.
    const view = readFileSync(join(webRoot, "..", "..", "docs", "requirements", "ds", "DS-11.ds.md"), "utf8");
    const fr1 = view.split("\n").find((l) => l.startsWith("1. Дві теми:")) ?? "";
    const named = fr1.match(/#[0-9A-F]{6}/g);
    const [page, card] = [colors["surface-100"], colors["surface-200"]];
    expect(named).toEqual([page.light, card.light, page.dark, card.dark]);
    const light = block(':root,\n[data-theme="light"]');
    expect(light).toContain(`--ws-surface-100: ${page.light};`);
    expect(light).toContain(`--ws-surface-200: ${card.light};`);
    const dark = block('[data-theme="dark"]');
    expect(dark).toContain(`--ws-surface-100: ${page.dark};`);
    expect(dark).toContain(`--ws-surface-200: ${card.dark};`);
  });

  it("DS-11@ds FR 5: the theme is chosen only by data-theme on the root (or the system scheme); no component stylesheet has theme logic", () => {
    const sheets = (dir: string): string[] =>
      readdirSync(dir).flatMap((n) => {
        const full = join(dir, n);
        return statSync(full).isDirectory() ? sheets(full) : n.endsWith(".css") ? [full] : [];
      });
    const component = [
      ...sheets(uiStyles).filter((f) => !/(tokens|base)\.css$/.test(f)),
      ...sheets(join(webRoot, "src")),
    ];
    expect(component.length).toBeGreaterThan(5);
    for (const file of component) {
      const css = readFileSync(file, "utf8");
      expect(css, file).not.toMatch(/data-theme|prefers-color-scheme/);
    }
    // base.css only re-declares the focus token on themed elements (no colour of its own there).
    const base = readFileSync(join(uiStyles, "base.css"), "utf8");
    expect(base).not.toMatch(/prefers-color-scheme/);
    expect(base.match(/\[data-theme[^\]]*\]\s*\{[^}]*\}/g)?.join("")).not.toMatch(
      /#[0-9a-f]{3,8}\b|rgba?\(/i,
    );
  });

  it("DS-11@ds FR 7, AC1: before the app's code — no stored choice leaves the root to the system dark rule (dark surface-100); a stored «Темна» is on the root at once", () => {
    const script = readFileSync(join(webRoot, "public", "theme-init.js"), "utf8");
    const html = readFileSync(join(webRoot, "index.html"), "utf8");
    // A classic blocking script in <head>, before the module bundle.
    expect(html.indexOf('<script src="./theme-init.js"></script>')).toBeLessThan(
      html.indexOf('type="module"'),
    );
    new Function(script)();
    expect(root.hasAttribute(THEME_ATTRIBUTE)).toBe(false);
    const system = tokensCss.slice(tokensCss.indexOf("@media (prefers-color-scheme: dark)"));
    expect(system).toMatch(
      /^@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme="light"\]\) \{/,
    );
    expect(system.slice(0, system.indexOf("}"))).toContain(
      `--ws-surface-100: ${colors["surface-100"].dark};`,
    );
    localStorage.setItem(THEME_STORAGE_KEY, "dark");
    new Function(script)();
    expect(root.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
  });

  it("DS-11@ds EC1: blocked storage — the pre-paint script keeps the system theme and the switch still works for this page view", async () => {
    const get = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    try {
      new Function(readFileSync(join(webRoot, "public", "theme-init.js"), "utf8"))();
      expect(root.hasAttribute(THEME_ATTRIBUTE)).toBe(false);
      await openProfile();
      expect(option("Як у системі").checked).toBe(true);
      act(() => option("Темна").click());
      expect(root.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
    } finally {
      get.mockRestore();
      set.mockRestore();
    }
  });

  it("DS-11@ds EC2: print uses the light theme whatever is chosen", () => {
    const print = tokensCss.slice(tokensCss.indexOf("@media print {"));
    expect(print).toMatch(
      /^@media print \{\s*:root:not\(\[data-theme="light"\]\),\s*:root,\s*\[data-theme\] \{/,
    );
    expect(print.slice(0, print.indexOf("}"))).toContain(`--ws-surface-100: ${colors["surface-100"].light};`);
  });
});
