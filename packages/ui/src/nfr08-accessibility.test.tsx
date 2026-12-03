import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { formatMoney, I18nProvider, speakMoney } from "@willowsum/i18n";
import { Amount, HideAmountsProvider } from "./privacy/HideAmounts.tsx";
import { colors, CONTRAST_MINIMUM, CONTRAST_PAIRS, contrastRatio, THEME_ONLY_PAIRS } from "./tokens/index.ts";

/**
 * NFR-08@PoC in `@willowsum/ui`: the colours' contrast (FR 3), the sign and the spoken form of an amount (FR 5),
 * and the focus ring and skip links as written in the base stylesheet (FR 1, FR 2). The view:
 * docs/requirements/nfr/NFR-08.poc.md. The PoC has the light theme only (П-25); dark is checked too, as it is cheap.
 */
afterEach(cleanup);
const plain = (s: string | null) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const base = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "styles/base.css"), "utf8");

describe("NFR-08@PoC FR 3: contrast", () => {
  it("NFR-08@PoC FR 3: every text pair of the palette is at least 4.5 : 1 and every interface or graphic pair at least 3 : 1", () => {
    const failures: string[] = [];
    let text = 0;
    let ui = 0;
    for (const { fg, bg, kind, source } of CONTRAST_PAIRS) {
      for (const theme of ["light", "dark"] as const) {
        if (kind === "text") text += 1;
        else ui += 1;
        const ratio = contrastRatio(colors[fg][theme], colors[bg][theme]);
        if (ratio < CONTRAST_MINIMUM[kind])
          failures.push(`${source}: ${fg} on ${bg} ${theme} ${ratio.toFixed(2)}`);
      }
    }
    for (const { fg, bg, kind, source, theme } of THEME_ONLY_PAIRS) {
      const ratio = contrastRatio(colors[fg][theme], colors[bg][theme]);
      if (ratio < CONTRAST_MINIMUM[kind])
        failures.push(`${source}: ${fg} on ${bg} ${theme} ${ratio.toFixed(2)}`);
    }
    expect(failures).toEqual([]);
    // The list is long enough to mean something: it holds both kinds and the accent colours.
    expect(text).toBeGreaterThan(50);
    expect(ui).toBeGreaterThan(30);
  });

  it("NFR-08@PoC FR 3: the accent colours are on the list — the amber fill with its text, the link, the focus ring and the gain and loss inks", () => {
    const fgs = new Set(CONTRAST_PAIRS.map((p) => p.fg));
    for (const accent of ["on-accent", "link", "focus", "gain", "loss", "brand", "brand-2"] as const)
      expect(fgs.has(accent), accent).toBe(true);
    expect(CONTRAST_PAIRS.some((p) => p.bg === "accent" && p.fg === "on-accent" && p.kind === "text")).toBe(
      true,
    );
  });

  it("NFR-08@PoC FR 3: the contrast function itself is right — black on white is 21 : 1 and a grey that is too light fails", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
    expect(contrastRatio("#8A8F99", "#FFFFFF")).toBeLessThan(CONTRAST_MINIMUM.text);
  });
});

describe("NFR-08@PoC FR 5: amounts are spoken with the currency and the sign", () => {
  const view = (value: string, spoken: string, locale: "uk" | "en" = "uk") =>
    render(
      <I18nProvider initialLocale={locale}>
        <HideAmountsProvider>
          <Amount value={value} spoken={spoken} />
        </HideAmountsProvider>
      </I18nProvider>,
    );

  it("NFR-08@PoC FR 5: −5 EUR on the screen is read as «мінус 5,00 євро»; the visible text is hidden from the reader so it is not read twice", () => {
    const { container } = view(
      formatMoney("uk", "-5", "EUR"),
      speakMoney("uk", "-5", "EUR", { signed: true }),
    );
    expect(plain(container.querySelector("[aria-hidden='true']")!.textContent)).toBe("−5,00 €");
    expect(plain(container.querySelector(".ws-visually-hidden")!.textContent)).toBe("мінус 5,00 євро");
  });

  it("NFR-08@PoC FR 5: an income is «плюс …» and, in English, «minus 5.00 euros»", () => {
    expect(plain(speakMoney("uk", "3200", "UAH", { signed: true }))).toBe("плюс 3 200,00 гривні");
    const { container } = view(
      formatMoney("en", "-5", "EUR"),
      speakMoney("en", "-5", "EUR", { signed: true }),
      "en",
    );
    expect(plain(container.querySelector(".ws-visually-hidden")!.textContent)).toBe("minus 5.00 euros");
  });
});

describe("NFR-08@PoC FR 1, FR 2: the focus ring and the skip links", () => {
  const block = (selector: string) =>
    new RegExp(`(?:^|\\n)${selector.replace(/[.:*[\]]/g, "\\$&")}\\s*\\{([^}]*)\\}`).exec(base)?.[1] ?? "";

  it("NFR-08@PoC FR 1: the ring of every focused element is solid, 3 px and offset, and no rule removes it for a keyboard user", () => {
    const ring = block(":focus-visible");
    expect(ring).toMatch(/outline:\s*var\(--ws-focus-ring-width\) solid var\(--ws-focus-ring-color\)/);
    expect(ring).toMatch(/outline-offset:\s*var\(--ws-focus-ring-offset\)/);
    // The one rule that drops the outline is for programmatic focus of tabindex="-1" areas, never for the keyboard.
    expect(base).toMatch(/\[tabindex="-1"\]:focus:not\(:focus-visible\)\s*\{\s*outline:\s*none;/);
    expect([...base.matchAll(/outline:\s*none/g)]).toHaveLength(1);
  });

  it("NFR-08@PoC FR 2: a skip link waits above the window and comes into view on focus, over the other layers", () => {
    expect(block(".ws-skip")).toMatch(/position:\s*fixed;/);
    expect(block(".ws-skip")).toMatch(/transform:\s*translateY\(-200%\)/);
    expect(block(".ws-skip")).toMatch(/z-index:\s*var\(--ws-layer-top\)/);
    expect(block(".ws-skip:focus")).toMatch(/transform:\s*none/);
  });
});
