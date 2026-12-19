import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatMoney, I18nProvider, speakMoney } from "@willowsum/i18n";
import { Amount, HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { StatusMark } from "../status/StatusMark.tsx";
import { UsageStatus } from "../status/UsageStatus.tsx";
import { colors } from "../tokens/index.ts";
import { formatCompactAmount } from "./compact.ts";
import { FitAmount } from "./FitAmount.tsx";

/** CMP-07@poc «Сума»: the criteria not covered by the other amount tests. View: docs/requirements/cmp/CMP-07.poc.md. */
const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(resolve(here, "../styles/components.css"), "utf8");
const tokens = readFileSync(resolve(here, "../styles/tokens.css"), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
const lightToken = (name: string) => tokens.match(new RegExp(`--ws-${name}:\\s*(#[0-9A-Fa-f]{6})`))?.[1];
const norm = (s: string | null) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const wrap = (ui: React.ReactNode) => (
  <I18nProvider initialLocale="uk">
    <HideAmountsProvider initialHidden={false}>{ui}</HideAmountsProvider>
  </I18nProvider>
);

afterEach(cleanup);

describe("CMP-07@poc: colour of an amount", () => {
  it("CMP-07@poc AC3: a debt of 1 240,00 EUR is «−1 240,00 €» with a true minus, in ink 1B2230, not red", () => {
    const value = formatMoney("uk", "-1240", "EUR");
    expect(norm(value)).toBe("−1 240,00 €");
    const { container } = render(wrap(<Amount value={value} spoken={speakMoney("uk", "-1240", "EUR")} />));
    const amount = container.querySelector<HTMLElement>(".ws-amount")!;
    expect(norm(amount.querySelector("[aria-hidden='true']")!.textContent)).toBe("−1 240,00 €");
    expect(amount.textContent).not.toContain("-");
    // No tone class and no colour of its own: the amount inherits the page ink (--ws-ink); its value is in the token snapshot.
    expect(amount.className).not.toMatch(/ws-(gain|loss)/);
    expect(rule(".ws-amount")).not.toMatch(/color/);
    expect(lightToken("ink")).toBe(colors.ink.light);
  });

  it("CMP-07@poc AC10: «! Дефіцит −43,00 €» is `loss` B23A3A; «−45,00 €» in the «Залишок» column stays ink, the state line has «✕ перевищено»", () => {
    const { container } = render(
      wrap(
        <>
          <span data-testid="deficit">
            <StatusMark id="v.deficit" params={{ amount: formatMoney("uk", "-43", "EUR") }} />
          </span>
          <span data-testid="left">
            <Amount value={formatMoney("uk", "-45", "EUR")} />
          </span>
          <UsageStatus spent="145" limit="100" />
        </>,
      ),
    );
    const deficit = container.querySelector<HTMLElement>("[data-testid=deficit] .ws-status")!;
    expect(deficit.dataset["ink"]).toBe("loss");
    const shown = [...deficit.querySelectorAll("[aria-hidden='true']")].map((n) => norm(n.textContent));
    expect(shown.join(" ")).toBe("! Дефіцит −43,00 €");
    expect(rule('.ws-status[data-ink="loss"]')).toMatch(/color:\s*var\(--ws-loss\)/);
    expect(lightToken("loss")).toBe(colors.loss.light);

    const left = container.querySelector<HTMLElement>("[data-testid=left] .ws-amount")!;
    expect(norm(left.textContent)).toBe("−45,00 €");
    expect(left.className).not.toMatch(/ws-(gain|loss)/);
    expect(left.closest(".ws-status")).toBeNull();
    const over = [...container.querySelectorAll(".ws-usage [aria-hidden='true']")]
      .map((n) => norm(n.textContent))
      .filter((t) => t === "✕" || t === "перевищено");
    expect(over).toEqual(["✕", "перевищено"]);
  });
});

describe("CMP-07@poc: lists and wrapping", () => {
  it("CMP-07@poc AC5: ten amounts of size `m` all have two decimals and tabular figures, so the commas align", () => {
    const values = ["0", "7", "12.5", "99.99", "1000", "-48.3", "250.05", "12345.6", "3.14", "-0.5"];
    const { container } = render(
      wrap(
        <ul>
          {values.map((v) => (
            <li key={v}>
              <Amount value={formatMoney("uk", v, "EUR")} size="amount-m" />
            </li>
          ))}
        </ul>,
      ),
    );
    const amounts = [...container.querySelectorAll<HTMLElement>(".ws-amount")];
    expect(amounts).toHaveLength(10);
    for (const a of amounts) {
      expect(a.className).toContain("ws-text-amount-m");
      // Whatever the integer part, the comma is followed by exactly two digits and the currency.
      expect(norm(a.textContent)).toMatch(/,\d{2} €$/);
    }
    expect(rule(".ws-amount")).toMatch(/font-variant-numeric:\s*tabular-nums/);
  });

  it("CMP-07@poc AC6: «12 345,67 €» is one unbreakable run: no ordinary space inside, so it moves to a new line as a whole", () => {
    const value = formatMoney("uk", "12345.67", "EUR");
    const { container } = render(
      wrap(
        <p>
          Залишок на рахунку: <FitAmount value={value} compact={null} />
        </p>,
      ),
    );
    const fit = container.querySelector<HTMLElement>(".ws-amount-fit")!;
    expect(fit.textContent).not.toMatch(/ /);
    expect(fit.textContent).toContain("12 345,67 €");
    expect(rule(".ws-amount-fit")).toMatch(/display:\s*inline-block/);
    expect(rule(".ws-amount-fit")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".ws-amount")).toMatch(/white-space:\s*nowrap/);
  });
});

describe("CMP-07@poc AC4: the full value comes back when the container widens", () => {
  let boxWidth = 0;
  let observe: (() => void) | undefined;

  beforeEach(() => {
    // jsdom has no layout: the width of a text is 10 px per character at 100 % of the font size.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const scale = parseFloat(this.style.fontSize || "1");
      return { width: (this.textContent ?? "").length * 10 * scale } as DOMRect;
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => boxWidth);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          observe = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("CMP-07@poc AC4: narrow → «12,35 трлн €» with the dashed-underline state; wide → the full value, no underline", () => {
    const value = formatMoney("uk", "12345678901234", "EUR");
    const compact = formatCompactAmount({ value: "12345678901234.00", currency: "€", locale: "uk" })!;
    boxWidth = 120;
    const { container } = render(
      wrap(
        <div>
          <FitAmount value={value} compact={compact} />
        </div>,
      ),
    );
    const fit = () => container.querySelector<HTMLElement>(".ws-amount-fit")!;
    expect(norm(container.querySelector(".ws-amount")!.textContent)).toBe("12,35 трлн €");
    // The underline rule belongs to `[tabindex]`, which only an abbreviated amount has.
    expect(fit().hasAttribute("tabindex")).toBe(true);
    expect(norm(fit().querySelector(".ws-visually-hidden")!.textContent)).toBe("12 345 678 901 234,00 €");

    boxWidth = 400;
    act(() => observe!());
    expect(norm(container.querySelector(".ws-amount")!.textContent)).toBe("12 345 678 901 234,00 €");
    expect(fit().hasAttribute("tabindex")).toBe(false);
    expect(fit().querySelector(".ws-visually-hidden")).toBeNull();
    expect(rule(".ws-amount-fit[tabindex] > .ws-amount")).toMatch(/underline dashed/);
  });
});
