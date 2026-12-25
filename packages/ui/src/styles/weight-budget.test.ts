// @vitest-environment node
import { readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Release ds, row C1: the weight budgets of the fonts and icons of design v2 (decision log 2026-12-20-ds-c1-tokens,
 * «Бюджет шрифтів та іконок»; raised for the 300 face in 2026-12-22-owner-canvas-basis). A font face is downloaded only for the characters a page uses (`unicode-range`), so
 * the budget counts the woff2 files a v2 page can need for Ukrainian and English text: Onest 300/400/500/600 and the
 * wordmark (Inter Tight 600, Latin letters only).
 */
const KIB = 1024;
const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const size = (pkg: string, file: string) =>
  statSync(here(`../../node_modules/@fontsource/${pkg}/files/${pkg}-${file}-normal.woff2`)).size;
const onest = (subsets: readonly string[]) =>
  subsets
    .flatMap((s) => [300, 400, 500, 600].map((w) => size("onest", `${s}-${w}`)))
    .reduce((a, b) => a + b, 0);
const wordmark = size("inter-tight", "latin-600");

describe("C1: font and icon weight budgets of design v2", () => {
  it("a typical v2 page (Latin and Cyrillic) downloads at most 115 KiB of fonts", () => {
    expect(onest(["latin", "cyrillic"]) + wordmark).toBeLessThanOrEqual(115 * KIB);
  });

  it("every v2 face for Ukrainian and English (with the -ext subsets) is at most 180 KiB", () => {
    expect(onest(["latin", "latin-ext", "cyrillic", "cyrillic-ext"]) + wordmark).toBeLessThanOrEqual(
      180 * KIB,
    );
  });

  it("the icon set (SVG sources of the registry) is at most 40 KiB", () => {
    const dir = here("../icons/svg/");
    const files = readdirSync(dir).filter((f) => f.endsWith(".svg"));
    expect(files.length).toBeGreaterThan(0);
    const total = files.map((f) => statSync(`${dir}${f}`).size).reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(40 * KIB);
  });
});
