import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { WizardBar } from "./WizardBar.tsx";

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
);
const show = (ui: React.ReactElement, locale: "uk" | "en" = "uk") =>
  render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);

afterEach(cleanup);

describe("SCR-02 (main-flows): the wizard bottom bar", () => {
  it("SCR-02 AC11: «Назад», the status line, the quiet action and the primary action with the next step's name; no «Крок N з M»", () => {
    const onBack = vi.fn();
    const onQuiet = vi.fn();
    const onPrimary = vi.fn();
    const { container } = show(
      <WizardBar
        onBack={onBack}
        status="12 наявних, 3 нові"
        quiet={{ label: "Імпортувати без категорій", onClick: onQuiet }}
        primary={{ label: "До перевірки", onClick: onPrimary }}
      />,
    );
    const group = screen.getByRole("group", { name: "Дії майстра" });
    const buttons = [...group.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).toEqual(["Назад", "Імпортувати без категорій", "До перевірки"]);
    expect(screen.getByRole("status").textContent).toBe("12 наявних, 3 нові");
    expect(container.textContent).not.toMatch(/Крок \d+ з \d+/);
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    fireEvent.click(screen.getByRole("button", { name: "Імпортувати без категорій" }));
    fireEvent.click(screen.getByRole("button", { name: "До перевірки" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(onQuiet).toHaveBeenCalledTimes(1);
    expect(onPrimary).toHaveBeenCalledTimes(1);
  });

  it("SCR-02 AC12: on the accounts step the quiet action is absent; the bar has at most two buttons on the right", () => {
    show(
      <WizardBar
        onBack={() => {}}
        status="3 рахунки буде створено, 1 без залишку"
        primary={{ label: "Застосувати", onClick: () => {} }}
      />,
    );
    const group = screen.getByRole("group", { name: "Дії майстра" });
    expect(group.querySelectorAll("button").length).toBe(2);
    expect(screen.getByRole("status").textContent).toContain("1 без залишку");
  });

  it("SCR-02 «Майстер з релізу main-flows»: the status line is Inter 14/20 in `ink-muted`", () => {
    const rule = css.match(/\n\.ws-wizard-bar-status,\n\.ws-wizard-bar-reason\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("color: var(--ws-ink-muted);");
    expect(rule).toContain("font-size: var(--ws-text-body-sm-size);");
    expect(rule).toContain("line-height: var(--ws-text-body-sm-line);");
  });

  it("SCR-02 «Майстер з релізу main-flows»: a disabled primary action stays in place with its reason shown beside it (П-13 disabled)", () => {
    show(
      <WizardBar
        status="2 нові категорії"
        primary={{
          label: "Застосувати",
          onClick: () => {},
          disabled: true,
          reason: "Відкрийте крок «Категорії»",
        }}
      />,
    );
    const primary = screen.getByRole("button", { name: "Застосувати" });
    expect(primary.hasAttribute("disabled") || primary.getAttribute("aria-disabled") === "true").toBe(true);
    const reason = screen.getByText("Відкрийте крок «Категорії»");
    expect(primary.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("SCR-02 «Майстер з релізу main-flows»: «Назад» is absent on the first step; loading marks the primary action busy; en strings are complete", () => {
    show(<WizardBar status="" primary={{ label: "Next", onClick: () => {}, loading: true }} />, "en");
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.getByRole("group", { name: "Wizard actions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next" }).getAttribute("aria-busy")).toBe("true");
  });
});
