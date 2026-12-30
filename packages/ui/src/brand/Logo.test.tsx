import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { act, render, screen } from "@testing-library/react";
import { BRAND_NAME, I18nProvider } from "@willowsum/i18n";
import { LOGO_MIN_MARK_HEIGHT, LOGO_MIN_WIDTH, Logo, MARK_MIN_SIZE } from "./Logo.tsx";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const tokens = read("../styles/tokens.css");
const css = read("../styles/components.css").replace(/\/\*[\s\S]*?\*\//g, "");
const declarations = (selector: string) =>
  new RegExp(`(?:^|\\n)${selector.replace(/\./g, "\\.")}\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
/** A token's value in rem or px, as px (1 rem = 16 px). */
const tokenPx = (name: string) => {
  const m = new RegExp(`--ws-${name}:\\s*([\\d.]+)(rem|px)`).exec(tokens)!;
  return Number(m[1]) * (m[2] === "rem" ? 16 : 1);
};

const renderLogo = (props: Parameters<typeof Logo>[0]) =>
  render(
    <I18nProvider initialLocale="uk">
      <Logo {...props} />
    </I18nProvider>,
  );
const markOf = (container: HTMLElement) => container.querySelector("svg.ws-mark")!;

describe("DS-02@poc the logo", () => {
  it("DS-02@poc FR 7: the name in the logo is live text «Willowsum» in Inter Tight 600, tracking −2 %, colour ink, sized down from display-xl", () => {
    const { container } = renderLogo({ availableWidth: 200 });
    const name = container.querySelector(".ws-wordmark-name")!;
    expect(name.tagName).toBe("SPAN");
    expect(name.textContent).toBe(BRAND_NAME);
    expect(container.querySelector("img")).toBeNull();
    const nameRule = declarations(".ws-wordmark-name");
    expect(nameRule).toMatch(/font-family:\s*var\(--ws-font-wordmark\)/);
    expect(tokens).toMatch(/--ws-font-wordmark:\s*"?Inter Tight/);
    expect(nameRule).toMatch(/font-weight:\s*600/);
    expect(nameRule).toMatch(/letter-spacing:\s*-0\.02em/);
    expect(declarations(".ws-wordmark")).toMatch(/color:\s*var\(--ws-ink\)/);
    // The name is smaller than display-xl (56 px) — the style scaled down to the 18 px of the sidebar.
    const size = /font-size:\s*var\(--ws-([a-z0-9-]+)\)/.exec(nameRule)![1]!;
    expect(tokenPx(size)).toBe(18);
    expect(tokenPx("text-display-xl-size")).toBe(56);
    expect(tokenPx(size)).toBeLessThan(tokenPx("text-display-xl-size"));
  });

  it("DS-02@poc FR 9: the mark is never smaller than 16 px, and the horizontal logo never has a mark under 24 px or a box under 96 px", () => {
    expect([MARK_MIN_SIZE, LOGO_MIN_MARK_HEIGHT, LOGO_MIN_WIDTH]).toEqual([16, 24, 96]);
    const small = renderLogo({ markSize: 8, availableWidth: 300 }).container;
    // A mark under 24 px high does not make a logo: the mark alone, clamped to 16 px.
    expect(small.querySelector(".ws-wordmark-name")).toBeNull();
    expect(markOf(small).getAttribute("width")).toBe("16");
    expect(markOf(small).getAttribute("height")).toBe("16");
    const exact = renderLogo({ markSize: 24, availableWidth: 96 }).container;
    expect(exact.querySelector(".ws-wordmark-name")?.textContent).toBe(BRAND_NAME);
    expect(markOf(exact).getAttribute("height")).toBe("24");
    // The gap between the mark and the name is a third of the 24 px mark (space-2 = 8 px).
    const gap = /gap:\s*var\(--ws-([a-z0-9-]+)\)/.exec(declarations(".ws-wordmark"))![1]!;
    expect(tokenPx(gap) * 3).toBeGreaterThanOrEqual(24);
  });

  it("DS-02@poc AC3: a box narrower than 96 px or a mark lower than 24 px shows only the mark", () => {
    const narrow = renderLogo({ availableWidth: 95 }).container;
    expect(narrow.querySelector(".ws-wordmark-name")).toBeNull();
    expect(Number(markOf(narrow).getAttribute("width"))).toBeGreaterThanOrEqual(24);
    // The mark alone stays readable for a screen reader: «Willowsum».
    expect(screen.getAllByRole("img", { name: BRAND_NAME })).toHaveLength(1);
    const lowMark = renderLogo({ markSize: 23, availableWidth: 400 }).container;
    expect(lowMark.querySelector(".ws-wordmark-name")).toBeNull();
    const wide = renderLogo({ availableWidth: 96 }).container;
    expect(wide.querySelector(".ws-wordmark-name")).not.toBeNull();
  });

  it("DS-02@poc AC3: the logo measures its own box and drops the name when the header narrows", () => {
    let width = 200;
    const callbacks: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(() => ({ width }) as DOMRect);
    try {
      const { container } = renderLogo({});
      expect(container.querySelector(".ws-wordmark-name")).not.toBeNull();
      width = 80;
      act(() => callbacks.forEach((cb) => cb()));
      expect(container.querySelector(".ws-wordmark-name")).toBeNull();
    } finally {
      rect.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("DS-02@poc AC6: the logo link is named «Willowsum» in both variants, the mark inside is hidden from the reader", () => {
    const { container, rerender } = renderLogo({ availableWidth: 200, href: "#/budget" });
    expect(screen.getByRole("link", { name: BRAND_NAME }).getAttribute("href")).toBe("#/budget");
    expect(markOf(container).getAttribute("aria-hidden")).toBe("true");
    rerender(
      <I18nProvider initialLocale="uk">
        <Logo availableWidth={60} href="#/budget" />
      </I18nProvider>,
    );
    expect(screen.getByRole("link", { name: BRAND_NAME })).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });
});
