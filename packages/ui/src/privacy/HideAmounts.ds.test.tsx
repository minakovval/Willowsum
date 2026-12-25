// The stylesheet is read from disk; the component renders in jsdom.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatMoney, I18nProvider } from "@willowsum/i18n";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Delta } from "../amount/Delta.tsx";
import { FitAmount } from "../amount/FitAmount.tsx";
import { cssDeclarations } from "../tokens/index.ts";
import { Amount, HideAmountsProvider } from "./HideAmounts.tsx";

const sheet = cssDeclarations(
  readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"), "utf8"),
);
const value = (selector: string, property: string) =>
  sheet.find((d) => d.selector === selector && d.property === property)?.value;

const hidden = (ui: React.ReactNode) => render(<HideAmountsProvider initialHidden>{ui}</HideAmountsProvider>);
const plain = (s: string | null) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");

describe("CMP-07@ds AC12: a hidden amount is drawn as three dots", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.useRealTimers());

  it("CMP-07@ds AC12: three dots and the currency sign on the side the value had it, no digit in the DOM", () => {
    const { container } = hidden(
      <>
        <Amount value={"1\u00A0234\u00A0567,89\u00A0₴"} size="amount-m" />
        <Amount value="−€128,450.00" />
      </>,
    );
    const [after, before] = [...container.querySelectorAll(".ws-amount-hidden")];
    for (const amount of [after!, before!])
      expect(amount.querySelectorAll(".ws-amount-dots > span")).toHaveLength(3);
    const shown = (el: Element) => [...el.querySelector(".ws-glyph-main")!.children].map((c) => c.className);
    expect(shown(after!)).toEqual(["ws-amount-dots", "ws-amount-currency"]);
    expect(shown(before!)).toEqual(["ws-amount-currency", "ws-amount-dots"]);
    expect(after!.querySelector(".ws-amount-currency")!.textContent).toBe("₴");
    expect(container.innerHTML).not.toMatch(/567|128,450/);
    expect(screen.getAllByRole("button", { name: "Сума прихована" })).toHaveLength(2);
  });

  it("CMP-07@ds AC12: the mask is the same whatever the digits; several currencies keep no sign", () => {
    const { container } = hidden(
      <>
        <Amount value="1,00 €" />
        <Amount value="12 345 678 901 234,00 €" />
        <Amount value="5,00 € · 7,00 ₴" />
      </>,
    );
    const [short, long, two] = [...container.querySelectorAll(".ws-amount-hidden")];
    expect(short!.innerHTML).toBe(long!.innerHTML);
    expect(two!.querySelector(".ws-amount-currency")).toBeNull();
    expect(plain(two!.textContent)).toBe("•••");
  });

  it("CMP-07@ds AC12: the mask does not tell a negative amount from a positive one", () => {
    const { container } = hidden(
      <>
        <Amount value="1,00 €" />
        <Amount value="−98 765,00 €" />
      </>,
    );
    const [plus, minus] = [...container.querySelectorAll(".ws-amount-hidden")];
    expect(minus!.innerHTML).toBe(plus!.innerHTML);
  });

  it("CMP-07@ds AC12: design v1 keeps «•••»: the dots are in the layer of the new version only", () => {
    const { container } = hidden(<Amount value="1,00 €" />);
    expect(container.querySelector(".ws-glyph-v1")!.textContent).toBe("•••");
    expect(container.querySelector(".ws-glyph-main .ws-amount-dots")).not.toBeNull();
  });

  it("CMP-07@ds AC12, AC11: the display size keeps its small sign, and a hidden change draws the same dots", () => {
    const { container } = hidden(
      <>
        <FitAmount value="412 380 €" compact={null} size="display" />
        <Delta amount={{ value: "1200.00", currency: "EUR" }} />
      </>,
    );
    expect(container.querySelector('.ws-amount-fit[data-size="display"] .ws-amount-currency')).not.toBeNull();
    expect(container.querySelectorAll(".ws-delta .ws-amount-dots > span")).toHaveLength(3);
  });

  it("CMP-07@ds AC12: Enter shows the value for 3 s and the dots come back", () => {
    vi.useFakeTimers();
    const { container } = hidden(<Amount value="1,00 €" />);
    fireEvent.keyDown(screen.getByRole("button", { name: "Сума прихована" }), { key: "Enter" });
    expect(container.querySelector(".ws-amount-dots")).toBeNull();
    act(() => vi.advanceTimersByTime(3000));
    expect(container.querySelector(".ws-amount-dots")).not.toBeNull();
  });

  it("CMP-07@ds AC12: the dots are round, fixed by tokens, filled and ringed by a border (seen in forced colours)", () => {
    const dot = ".ws-amount-dots > span";
    expect(value(dot, "width")).toBe("calc(var(--ws-space-1) * 5 / 4)");
    expect(value(dot, "height")).toBe("calc(var(--ws-space-1) * 5 / 4)");
    expect(value(dot, "border")).toBe("calc(var(--ws-space-1) * 5 / 8) solid currentColor");
    expect(value(dot, "border-radius")).toBe("50%");
    expect(value(dot, "background")).toBe("currentColor");
  });

  it("CMP-07@ds AC12: the hidden amount takes the height of its line, its hit area stays 44 × 44", () => {
    expect(value('[data-design="v2"] .ws-amount-hidden', "min-height")).toBe("0");
    expect(value('[data-design="v2"] .ws-amount-hidden', "min-width")).toBe("0");
    expect(value('[data-design="v2"] .ws-amount-hidden::after', "height")).toBe(
      "max(100%, var(--ws-touch-target))",
    );
    expect(value('[data-design="v2"] .ws-amount-hidden::after', "width")).toBe(
      "max(100%, var(--ws-touch-target))",
    );
  });
});

/** The sign the mask shows, with «|» on the side of the dots. */
const signOf = (value: string, locale: "uk" | "en" = "uk") => {
  const { container, unmount } = render(
    <I18nProvider initialLocale={locale}>
      <HideAmountsProvider initialHidden>
        <Amount value={value} />
      </HideAmountsProvider>
    </I18nProvider>,
  );
  const main = container.querySelector(".ws-glyph-main")!;
  const sign = main.querySelector(".ws-amount-currency")?.textContent ?? null;
  const first = main.firstElementChild!.className === "ws-amount-currency";
  expect(main.textContent).not.toMatch(/\d/);
  unmount();
  return sign === null ? null : first ? `${sign}|` : `|${sign}`;
};

describe("CMP-07@ds FR 5: the currency sign of a hidden amount", () => {
  it.each([
    ["PLN", "zł"],
    ["CHF", "CHF"],
    ["CZK", "Kč"],
    ["SEK", "kr"],
    ["EUR", "€"],
    ["UAH", "₴"],
  ] as const)("CMP-07@ds FR 5: %s keeps its sign on its side", (code, symbol) => {
    expect(signOf(formatMoney("uk", "-1234.50", code))).toBe(`|${symbol}`);
    expect(signOf(formatMoney("en", "-1234.50", code), "en")).toBe(`${symbol}|`);
  });

  it("CMP-07@ds FR 5: several currencies keep no sign, also when only one of them is a symbol", () => {
    expect(signOf(`${formatMoney("uk", "5", "EUR")} · ${formatMoney("uk", "7", "PLN")}`)).toBeNull();
    expect(signOf(`${formatMoney("uk", "5", "EUR")} · ${formatMoney("uk", "7", "UAH")}`)).toBeNull();
  });
});
