import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import { colors, contrastRatio, CONTRAST_MINIMUM, CONTRAST_PAIRS, layout } from "../tokens/index.ts";
import { FormDialog } from "./FormDialog.tsx";

/**
 * DS-01@PoC AC1, second half (lead decision 2026-12-03, docs/decisions/log/2026-12-03-ds01-form-cancel-quiet.md): next to
 * the filled `brand` main action of a form, «Скасувати» is the quiet CMP-01 text button — no fill, no border, `link`
 * text — in both themes, with the 3 px focus ring and the 44 × 44 px hit area every button has. jsdom does not resolve
 * `var(--ws-…)`: the rules are read from the stylesheets and the token values checked. Synthetic texts only.
 */
afterEach(cleanup);

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const read = (file: string) => strip(readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8"));
const components = read("../styles/components.css");
const base = read("../styles/base.css");
/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[}{])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
}

function form(locale: Locale, onClose = () => {}) {
  return render(
    <I18nProvider initialLocale={locale}>
      <FormDialog
        open
        onClose={onClose}
        title="Новий рахунок"
        closeLabel="Закрити"
        steps={[{ label: "Основне" }]}
        fields={[{ id: "name", label: "Назва", required: true, empty: true }]}
        submitLabel="Додати рахунок"
        onSubmit={() => {}}
      >
        {() => <span>—</span>}
      </FormDialog>
    </I18nProvider>,
  );
}

const bar = () => [...document.querySelectorAll<HTMLButtonElement>(".ws-dialog-actions .ws-dialog-action")];

describe("DS-01@PoC AC1: «Скасувати» next to the main action is quiet", () => {
  it("DS-01@PoC AC1: one filled `brand` button in the form bar; «Скасувати» is the quiet text button, not secondary", () => {
    form("uk");
    const dialog = screen.getByRole("dialog", { name: "Новий рахунок" });
    const cancel = within(dialog).getByRole("button", { name: "Скасувати" });
    expect(cancel.dataset["variant"]).toBe("quiet");
    expect(cancel.className.split(" ")).toEqual(["ws-button", "ws-dialog-action", "ws-button-quiet"]);
    const filled = bar().filter((b) => b.classList.contains("ws-button-primary"));
    expect(filled.map((b) => b.textContent)).toEqual(["Додати рахунок"]);
    expect(bar().filter((b) => b.dataset["variant"] === "secondary")).toEqual([]);
  });

  it("DS-01@PoC AC1: the en catalogue says «Cancel», the same quiet button", () => {
    form("en");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(cancel.dataset["variant"]).toBe("quiet");
    expect(cancel.classList.contains("ws-button-quiet")).toBe(true);
  });

  it("DS-01@PoC AC1: «Скасувати» still closes the form, by click and from the keyboard", () => {
    const onClose = vi.fn();
    form("uk", onClose);
    const cancel = screen.getByRole("button", { name: "Скасувати" });
    fireEvent.click(cancel);
    expect(onClose).toHaveBeenCalledTimes(1);
    // A native <button>: Enter and Space press it; it stays in the focus order.
    expect(cancel.tagName).toBe("BUTTON");
    expect(cancel.getAttribute("tabindex")).toBeNull();
    expect(cancel.hasAttribute("aria-disabled")).toBe(false);
  });

  it("DS-01@PoC AC1: the quiet look — transparent fill and border, `link` text #1D4E89 (dark #9DB2C8), hover `surface-300` with an underline", () => {
    const quiet = rule(components, ".ws-button-quiet");
    expect(quiet).toContain("border-color: transparent;");
    expect(quiet).toContain("background: transparent;");
    expect(quiet).toContain("color: var(--ws-link);");
    const hover = rule(components, ".ws-button-quiet:hover");
    expect(hover).toContain("background: var(--ws-surface-300);");
    expect(hover).toContain("text-decoration: underline;");
    expect(colors.link.light).toBe("#1D4E89");
    expect(colors.link.dark).toBe("#9DB2C8");
    // The dialog bar adds no fill or border of its own that would turn it back into a secondary button.
    const action = rule(components, ".ws-dialog-action");
    expect(action).not.toMatch(/background|border/);
  });

  it("DS-01@PoC AC1: `link` on the dialog surface and on the hover fill reads at 4.5 : 1 in the light and the dark theme", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const bg of ["surface-200", "surface-300"] as const) {
        const ratio = contrastRatio(colors.link[theme], colors[bg][theme]);
        expect(ratio, `${theme} link on ${bg}`).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      }
    }
    expect(CONTRAST_PAIRS.some((p) => p.fg === "link" && p.bg === "surface-200")).toBe(true);
    expect(CONTRAST_PAIRS.some((p) => p.fg === "link" && p.bg === "surface-300")).toBe(true);
  });

  it("DS-01@PoC AC1: the focus ring is 3 px with a 2 px offset and the hit area at least 44 × 44 px, as for every button", () => {
    const ring = rule(base, ":focus-visible");
    expect(ring).toContain("outline: var(--ws-focus-ring-width) solid var(--ws-focus-ring-color);");
    expect(ring).toContain("outline-offset: var(--ws-focus-ring-offset);");
    expect(layout["focus-ring-width"]).toBe(3);
    expect(layout["focus-ring-offset"]).toBe(2);
    const hit = rule(components, ".ws-button::after");
    expect(hit).toContain("width: max(100%, var(--ws-touch-target));");
    expect(hit).toContain("height: max(100%, var(--ws-touch-target));");
    expect(layout["touch-target"]).toBe(44);
    expect(rule(components, ".ws-button-quiet")).not.toMatch(/outline/);
  });

  it("DS-01@PoC AC1: the first safe control of a form without fields is still «Скасувати» (focus on open)", () => {
    render(
      <I18nProvider initialLocale="uk">
        <FormDialog
          open
          onClose={() => {}}
          title="Нова ціль"
          closeLabel="Закрити"
          steps={[{ label: "Основне" }]}
          fields={[]}
          submitLabel="Створити ціль"
          onSubmit={() => {}}
        >
          {() => <p>—</p>}
        </FormDialog>
      </I18nProvider>,
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Скасувати" }));
  });
});
