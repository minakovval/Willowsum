import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider, type Locale } from "@willowsum/i18n";
import { contrastRatio, colorValue, DESIGNS, designTokens, THEMES } from "../tokens/index.ts";
import { ChangedValue } from "./ChangedValue.tsx";

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"), "utf8");
const rules = [...css.matchAll(/([^{}]*\.ws-changed-[^{}]*)\{([^}]*)\}/g)].map((m) => m[2]).join("\n");

afterEach(cleanup);

const view = (ui: React.ReactElement, locale: Locale = "uk") =>
  render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>).container;

describe("ChangedValue", () => {
  it("CMP-79@ds AC 1: is <del> or <ins> with no hidden words on a line that names its side", () => {
    const c = view(
      <>
        <ChangedValue side="before">Таксі</ChangedValue>
        <ChangedValue side="after">Ринок</ChangedValue>
      </>,
    );
    expect(c.querySelector("del")!.textContent).toBe("Таксі");
    expect(c.querySelector("ins")!.textContent).toBe("Ринок");
    expect(c.querySelector(".ws-visually-hidden")).toBeNull();
  });

  it.each([
    ["uk", "було Таксі → стало Ринок"],
    ["en", "was Таксі → now Ринок"],
  ] as const)(
    "CMP-79@ds AC 2: inline, in %s, puts an arrow between the two and says which is which",
    (locale, text) => {
      const c = view(<ChangedValue before="Таксі" after="Ринок" />, locale);
      expect(c.textContent).toBe(text);
      expect(c.querySelector('[aria-hidden="true"]')!.textContent!.trim()).toBe("→");
    },
  );

  it("CMP-79@ds AC 3: is not struck through, green or red", () => {
    expect(rules).toContain("text-decoration: none");
    expect(rules).not.toMatch(/line-through|gain|loss|positive|negative/);
  });

  it("CMP-79@ds EC 1: keeps AA contrast of the new value on the tint and of the muted old one, in every theme", () => {
    for (const design of DESIGNS)
      for (const theme of THEMES) {
        const c = (name: string) => colorValue(designTokens(design), name, theme)!;
        expect(contrastRatio(c("ink"), c("brand-tint"))).toBeGreaterThanOrEqual(4.5);
        for (const ground of ["surface-100", "surface-200"])
          expect(contrastRatio(c("ink-muted"), c(ground))).toBeGreaterThanOrEqual(4.5);
      }
  });
});
