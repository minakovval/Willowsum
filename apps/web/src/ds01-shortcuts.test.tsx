import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { App } from "./App.tsx";
import { ShortcutsDialog } from "./pages/ShortcutsDialog.tsx";
import { resetNavigationSession } from "./routing/session.ts";
import { SHORTCUTS } from "./routing/shortcuts.ts";

/**
 * DS-01@poc FR 11 on the real app shell: «?» lists the shortcuts, «N» opens «Додати», «G» then «T» / «B» / «G» / «A»
 * open the pages. They act on the physical key (`KeyboardEvent.code`), so the Ukrainian layout works too, and never
 * while the focus is in a field (input, textarea, select, contenteditable) or a window is open.
 */
const h1 = () => screen.getByRole("heading", { level: 1 }).textContent;
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
/** A keydown the way a browser sends it: `code` is the physical key, `key` the character of the layout. */
const press = (code: string, key: string, target: Element = document.body, shiftKey = false) =>
  act(() => {
    fireEvent.keyDown(target, { code, key, shiftKey });
  });
const help = () => screen.queryByRole("dialog", { name: "Клавіатурні скорочення" });
const addMenu = () => screen.queryByRole("menu", { name: "Додати" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  window.location.hash = "#/settings";
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("DS-01@poc FR 11: single-key shortcuts", () => {
  it("DS-01@poc FR 11: «?» opens the list of every shortcut; Esc closes it", () => {
    render(<App />);
    press("Slash", "?", document.body, true);
    const dialog = help()!;
    expect(dialog).not.toBeNull();
    const rows = within(dialog).getAllByRole("row");
    expect(rows.map((r) => r.textContent)).toEqual([
      "?Список скорочень",
      "/Пошук",
      "NДодати",
      "GTПерейти до «Транзакції»",
      "GBПерейти до «Бюджет»",
      "GGПерейти до «Цілі»",
      "GAПерейти до «Рахунки»",
    ]);
    act(() => {
      fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape", code: "Escape" });
    });
    expect(help()).toBeNull();
  });

  it("DS-01@poc FR 11: in the Ukrainian layout the physical keys work — Shift + «.» key («,») lists, «т» (KeyN) adds", () => {
    render(<App />);
    press("Slash", ",", document.body, true);
    expect(help()).not.toBeNull();
    act(() => {
      fireEvent.keyDown(document.activeElement!, { key: "Escape", code: "Escape" });
    });
    press("KeyN", "т");
    expect(addMenu()).not.toBeNull();
  });

  it("DS-01@poc FR 11: «N» opens the «Додати» menu with the focus on its first item; «T» there opens «Нова транзакція»", () => {
    render(<App />);
    press("KeyN", "n");
    const menu = addMenu()!;
    expect(menu).not.toBeNull();
    expect(document.activeElement).toBe(within(menu).getAllByRole("menuitem")[0]);
    press("KeyT", "t", document.activeElement!);
    expect(screen.getByRole("dialog", { name: "Нова транзакція" })).toBeTruthy();
  });

  it.each([
    ["KeyT", "е", "Транзакції"],
    ["KeyB", "и", "Бюджет"],
    ["KeyG", "п", "Цілі"],
    ["KeyA", "ф", "Рахунки"],
  ])(
    "DS-01@poc FR 11: Cyrillic layout — code KeyG with key «п», then %s («%s») opens «%s»",
    (code, key, title) => {
      render(<App />);
      press("KeyG", "п");
      press(code, key);
      go(window.location.hash);
      expect(h1()).toBe(title);
    },
  );

  it("DS-01@poc FR 11: «G» followed by a key that is not a page drops the sequence; that key acts on its own", () => {
    render(<App />);
    press("KeyG", "g");
    press("KeyN", "n");
    expect(window.location.hash).toBe("#/settings");
    expect(addMenu()).not.toBeNull();
  });

  it("DS-01@poc FR 11: a held «G» (key repeat) is one key, not «G» «G»", () => {
    render(<App />);
    act(() => {
      fireEvent.keyDown(document.body, { code: "KeyG", key: "g" });
      fireEvent.keyDown(document.body, { code: "KeyG", key: "g", repeat: true });
    });
    expect(window.location.hash).toBe("#/settings");
  });

  it("DS-01@poc FR 11: with Ctrl, Alt or Cmd the keys are left to the browser", () => {
    render(<App />);
    act(() => {
      fireEvent.keyDown(document.body, { code: "KeyN", key: "n", ctrlKey: true });
      fireEvent.keyDown(document.body, { code: "KeyN", key: "n", metaKey: true });
      fireEvent.keyDown(document.body, { code: "Slash", key: "?", shiftKey: true, altKey: true });
    });
    expect(addMenu()).toBeNull();
    expect(help()).toBeNull();
  });

  const field = (make: () => HTMLElement) => () => {
    const el = make();
    document.body.appendChild(el);
    el.focus();
    return el;
  };
  it.each([
    ["input", field(() => document.createElement("input"))],
    ["textarea", field(() => document.createElement("textarea"))],
    ["select", field(() => document.createElement("select"))],
    [
      "contenteditable",
      field(() => {
        const d = document.createElement("div");
        d.contentEditable = "true";
        // jsdom does not compute isContentEditable; the attribute is what the browser reads.
        Object.defineProperty(d, "isContentEditable", { value: true });
        return d;
      }),
    ],
  ])("DS-01@poc FR 11: with the focus in a %s no shortcut acts", (_name, make) => {
    render(<App />);
    const el = make();
    press("Slash", "?", el, true);
    press("KeyN", "n", el);
    press("KeyG", "п", el);
    press("KeyT", "е", el);
    expect(help()).toBeNull();
    expect(addMenu()).toBeNull();
    expect(window.location.hash).toBe("#/settings");
    el.remove();
  });

  it("DS-01@poc FR 11: with a window open no shortcut acts — not «?», not «N», not «G» «T»", () => {
    render(<App />);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    press("Slash", "?", document.body, true);
    press("KeyN", "n");
    press("KeyG", "g");
    press("KeyT", "t");
    expect(help()).toBeNull();
    expect(addMenu()).toBeNull();
    expect(window.location.hash).toBe("#/settings");
    dialog.remove();
  });

  it("DS-01@poc FR 11: while the list is open, its own keys do not stack a second window or navigate", () => {
    render(<App />);
    press("Slash", "?", document.body, true);
    press("KeyG", "g");
    press("KeyT", "t");
    press("Slash", "?", document.body, true);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(window.location.hash).toBe("#/settings");
  });

  it("DS-01@poc FR 11: the list is built from the same registry that handles the keys, in uk and en", () => {
    expect(SHORTCUTS.map((s) => s.keys.join(" "))).toEqual(["?", "/", "N", "G T", "G B", "G G", "G A"]);
    render(
      <I18nProvider initialLocale="en">
        <ShortcutsDialog open onClose={() => undefined} />
      </I18nProvider>,
    );
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(
      within(dialog)
        .getAllByRole("row")
        .map((r) => r.textContent),
    ).toEqual([
      "?Show shortcuts",
      "/Search",
      "NAdd",
      "GTGo to “Transactions”",
      "GBGo to “Budget”",
      "GGGo to “Goals”",
      "GAGo to “Accounts”",
    ]);
  });
});
