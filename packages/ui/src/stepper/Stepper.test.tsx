import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { colors, space } from "../tokens/index.ts";
import { Stepper, type StepperStep, type StepState } from "./Stepper.tsx";

/** CMP-14@poc «Індикатор кроків»: the criteria of docs/requirements/cmp/CMP-14.poc.md not covered by the status tests. */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, "../styles/components.css"), "utf8");
const tokens = readFileSync(resolve(here, "../styles/tokens.css"), "utf8");
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";
const light = (name: string) => tokens.match(new RegExp(`--ws-${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1];
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00A0\u202F]/g, " ").trim();
const steps = (names: string[], states: StepState[]): StepperStep[] =>
  names.map((label, i) => ({ label, state: states[i]! }));
const show = (ui: React.ReactElement) => render(<I18nProvider initialLocale="uk">{ui}</I18nProvider>);

afterEach(cleanup);

describe("CMP-14@poc Stepper", () => {
  it("CMP-14@poc AC1: in «Нова транзакція» on step 2 — step 1 is «✓» on 27704C and pressable, step 2 a pill on EEF2F7 with the number on 0B2545 and `aria-current`, step 3 the number on F1F1EF", () => {
    const { container } = show(
      <Stepper
        steps={steps(["Основне", "Контрагент і категорія", "Додатково"], ["done", "current", "available"])}
        onSelect={() => {}}
      />,
    );
    expect(container.querySelector("ol")!.getAttribute("data-size")).toBe("dialog");
    const items = [...container.querySelectorAll<HTMLElement>(".ws-stepper-step")];
    expect(items[0]!.tagName).toBe("BUTTON");
    expect(items[0]!.querySelector(".ws-stepper-mark svg")).not.toBeNull();
    expect(items[1]!.getAttribute("aria-current")).toBe("step");
    expect(items[1]!.querySelector(".ws-stepper-mark")!.textContent).toBe("2");
    expect(items[2]!.querySelector(".ws-stepper-mark")!.textContent).toBe("3");
    expect(items[2]!.tagName).toBe("BUTTON");
    expect(rule('.ws-stepper-step[data-state="done"] .ws-stepper-mark')).toContain(
      "background: var(--ws-gain);",
    );
    expect(light("gain")).toBe(colors.gain.light); // value: tokens/tokens.test.ts
    expect(rule('.ws-stepper-step[data-state="current"]')).toContain("background: var(--ws-tint-info);");
    expect(light("tint-info")).toBe(colors["tint-info"].light); // value: tokens/tokens.test.ts
    expect(rule('.ws-stepper-step[data-state="current"] .ws-stepper-mark')).toContain(
      "background: var(--ws-brand);",
    );
    expect(light("brand")).toBe(colors.brand.light); // value: tokens/tokens.test.ts
    expect(rule(".ws-stepper-mark")).toContain("background: var(--ws-surface-300);");
    expect(light("surface-300")).toBe(colors["surface-300"].light); // value: tokens/tokens.test.ts
  });

  it("CMP-14@poc AC2: a long step name in the `page` size wraps instead of pushing the next steps out of the row", () => {
    expect(rule('.ws-stepper[data-size="page"]')).toContain("flex-wrap: wrap;");
    expect(rule('.ws-stepper[data-size="page"] .ws-stepper-item')).toContain("min-width: 0;");
    expect(rule('.ws-stepper[data-size="page"] .ws-stepper-step')).toContain("overflow-wrap: anywhere;");
  });

  it("CMP-14@poc AC2: the import wizard header is the `page` size — 24 px circles, step 1 «✓» on 27704C, step 2 on 0B2545, step 3 on F1F1EF", () => {
    const { container } = show(
      <Stepper
        size="page"
        label="Кроки імпорту"
        steps={steps(["Файли", "Перевірка", "Результат"], ["done", "current", "available"])}
        onSelect={() => {}}
      />,
    );
    const list = container.querySelector("ol")!;
    expect(list.getAttribute("data-size")).toBe("page");
    expect(list.getAttribute("aria-label")).toBe("Кроки імпорту");
    const circle = rule('.ws-stepper[data-size="page"] .ws-stepper-mark');
    expect(circle).toContain("width: var(--ws-space-5);");
    expect(circle).toContain("height: var(--ws-space-5);");
    expect(space["space-5"]).toBe(24);
    // The dash is 32 × 1 px `line`; the dialog size keeps its 20 px circle.
    expect(rule('.ws-stepper[data-size="page"] .ws-stepper-dash')).toContain("width: var(--ws-space-6);");
    expect(rule('.ws-stepper[data-size="page"] .ws-stepper-dash')).toContain("background: var(--ws-line);");
    expect(rule(".ws-stepper-mark")).toContain("calc(var(--ws-space-4) + var(--ws-space-1))");
    // The states are the same as in `dialog`.
    const marks = [...container.querySelectorAll(".ws-stepper-mark")];
    expect(marks[0]!.querySelector("svg")).not.toBeNull();
    expect([marks[1]!.textContent, marks[2]!.textContent]).toEqual(["2", "3"]);
    expect(rule('.ws-stepper-step[data-state="done"] .ws-stepper-mark')).toContain("var(--ws-gain)");
    expect(rule('.ws-stepper-step[data-state="current"] .ws-stepper-mark')).toContain("var(--ws-brand)");
  });

  it("CMP-14@poc AC3: on step 3 pressing step 1 opens it with the entered values kept, and steps 2 and 3 stay available", () => {
    function Form() {
      const [at, setAt] = useState(2);
      const [name, setName] = useState("Кава");
      const state = (i: number): StepState => (i === at ? "current" : i < 2 ? "done" : "available");
      return (
        <>
          <Stepper
            steps={steps(["Основне", "Контрагент", "Додатково"], [state(0), state(1), state(2)])}
            onSelect={setAt}
          />
          <input aria-label="Назва" value={name} onChange={(e) => setName(e.target.value)} />
          <p data-testid="open">{at + 1}</p>
        </>
      );
    }
    show(<Form />);
    fireEvent.click(screen.getByRole("button", { name: "Крок 1: Основне — заповнено" }));
    expect(screen.getByTestId("open").textContent).toBe("1");
    expect((screen.getByLabelText("Назва") as HTMLInputElement).value).toBe("Кава");
    // Step 1 is now the current one; 2 and 3 are still pressable.
    expect(screen.getByRole("button", { name: "Крок 2: Контрагент — заповнено" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Крок 3: Додатково" }));
    expect(screen.getByTestId("open").textContent).toBe("3");
  });

  it("CMP-14@poc AC5: the «!» of a passed step with an empty required field is `on-warning` on `tint-warning` FBF3E8, with «— є помилка» in the name (DS-06@poc AC9)", () => {
    const { container } = show(
      <Stepper steps={steps(["Основне", "Готово"], ["error", "unavailable"])} onSelect={() => {}} />,
    );
    const mark = container.querySelector(".ws-stepper-mark")!;
    expect(mark.textContent).toBe("!");
    const r = rule('.ws-stepper-step[data-state="error"] .ws-stepper-mark');
    expect(r).toMatch(/background:\s*var\(--ws-tint-warning\)/);
    expect(r).toMatch(/color:\s*var\(--ws-on-warning\)/);
    expect(r).not.toMatch(/negative|loss/);
    expect(light("tint-warning")?.toUpperCase()).toBe(colors["tint-warning"].light); // value: tokens/tokens.test.ts
    expect(norm(container.querySelector(".ws-visually-hidden")!.textContent)).toMatch(/— є помилка$/);
  });

  it("CMP-14@poc AC6: a screen reader hears the number, the name and the state of every step", () => {
    const { container } = show(
      <Stepper
        steps={steps(
          ["Основне", "Контрагент", "Додатково", "Підсумок", "Готово"],
          ["done", "current", "available", "unavailable", "error"],
        )}
        onSelect={() => {}}
      />,
    );
    const names = [...container.querySelectorAll(".ws-stepper-step")].map((el) =>
      norm(el.querySelector(".ws-visually-hidden")!.textContent),
    );
    expect(names).toEqual([
      "Крок 1: Основне — заповнено",
      "Крок 2: Контрагент — поточний",
      "Крок 3: Додатково",
      "Крок 4: Підсумок — ще недоступний",
      "Крок 5: Готово — є помилка",
    ]);
    // The visible circle and label are hidden from the reader so the name is read once.
    for (const el of container.querySelectorAll(".ws-stepper-mark, .ws-stepper-label")) {
      expect(el.getAttribute("aria-hidden")).toBe("true");
    }
    expect(container.querySelector("ol")!.getAttribute("aria-label")).toBe("Кроки форми");
  });
});

describe("CMP-14@main-flows «Крок, якого може не бути»: a step with nothing to choose", () => {
  it("CMP-14@main-flows AC3: stays in the row with a visible note and says in its name that it is not needed; it does not open", () => {
    const onSelect = vi.fn();
    render(
      <I18nProvider initialLocale="uk">
        <Stepper
          steps={[
            { label: "Рахунки", state: "done" },
            { label: "Категорії", state: "unavailable", notNeeded: true },
            { label: "Перевірка", state: "current" },
          ]}
          onSelect={onSelect}
        />
      </I18nProvider>,
    );
    expect(screen.getByText("не потрібен")).toBeTruthy();
    const step = screen.getByRole("button", { name: "Крок 2: Категорії — не потрібен" });
    fireEvent.click(step);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
