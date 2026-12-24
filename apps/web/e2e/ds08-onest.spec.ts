import type { Page } from "@playwright/test";
import {
  AUTH_PATHS,
  CHILDREN,
  GALLERY_TOKENS_PATH,
  IMPORT_WIZARD_PATH,
  PROFILE_PATH,
  SECTIONS,
  SETTINGS_PATH,
  SPACE_SETTINGS_PATH,
} from "../src/routing/routes.ts";
import { expect, h1, test } from "./fixtures.ts";

/**
 * DS-08@ds (release ds, row C1 part 2) in a real browser at 1280 px, design v2 (`?design=v2`): the computed font of
 * every text element of every route, the font files the page downloads, and equal-width digits in Onest. The routes
 * come from the app's own route table (as in contrast.spec.ts), so a new route is checked without editing this file.
 */
test.use({ viewport: { width: 1280, height: 900 } });

const routes: readonly string[] = [
  "/",
  ...SECTIONS.flatMap((s) => s.pages.map((p) => p.path)),
  ...CHILDREN.map((c) => c.path),
  SETTINGS_PATH,
  PROFILE_PATH,
  SPACE_SETTINGS_PATH,
  IMPORT_WIZARD_PATH,
  GALLERY_TOKENS_PATH,
  ...Object.keys(AUTH_PATHS).filter((p) => p !== "/signup/check-email"),
];

interface TextFont {
  readonly element: string;
  readonly text: string;
  readonly stack: string;
  readonly wordmark: boolean;
}

/** Every rendered element with text of its own, its computed font stack, and whether it is the logo's wordmark. */
function textFonts(): TextFont[] {
  const out: TextFont[] = [];
  for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
    if (el.closest("script, style, template, [hidden]")) continue;
    const own = [...el.childNodes]
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent ?? "")
      .join("")
      .trim();
    const field =
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value || el.placeholder : "";
    const text = own || field;
    if (!text) continue;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") continue;
    out.push({
      element: `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? `.${el.className.split(" ")[0]}` : ""}`,
      text: text.slice(0, 40),
      stack: style.fontFamily,
      wordmark: el.closest(".ws-wordmark-name") !== null,
    });
  }
  return out;
}

const families = (stack: string) => stack.split(",").map((f) => f.trim().replace(/^["']|["']$/g, ""));

async function settle(page: Page): Promise<void> {
  await expect(h1(page).first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

test("DS-08@ds AC8: on every route of design v2 each text element's font stack starts with Onest; Inter Tight only for the wordmark; no Inter", async ({
  page,
}) => {
  const fontUrls: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "font") fontUrls.push(r.url());
  });
  const problems: string[] = [];
  let wordmarks = 0;
  for (const path of routes) {
    await page.goto(`/?design=v2#${path}`);
    await settle(page);
    const fonts = await page.evaluate(textFonts);
    expect(fonts.length, path).toBeGreaterThan(0);
    for (const f of fonts) {
      const list = families(f.stack);
      const first = f.wordmark ? "Inter Tight" : "Onest";
      if (f.wordmark) wordmarks++;
      if (list[0] !== first || list.includes("Inter") || (!f.wordmark && list.includes("Inter Tight")))
        problems.push(`${path} ${f.element} «${f.text}»: ${f.stack}`);
    }
  }
  expect(problems).toEqual([]);
  expect(wordmarks).toBeGreaterThan(0);
  // DS-08@ds FR 2: the fonts come from the product's own server; Onest is what the text downloads.
  const origin = new URL(page.url()).origin;
  expect(fontUrls.length).toBeGreaterThan(0);
  for (const url of fontUrls) expect(new URL(url).origin, url).toBe(origin);
  expect(fontUrls.some((u) => /onest-latin-400-normal/.test(u))).toBe(true);
  expect(fontUrls.some((u) => /\/inter-(latin|cyrillic)/.test(u))).toBe(false);
});

test("DS-08@ds AC1: in design v2 the page heading is drawn in Onest 600 with tracking −0.01 em", async ({
  page,
}) => {
  await page.goto(`/?design=v2#${GALLERY_TOKENS_PATH}`);
  await settle(page);
  const heading = await h1(page)
    .first()
    .evaluate((el) => {
      const s = getComputedStyle(el);
      return { family: s.fontFamily, weight: s.fontWeight, tracking: s.letterSpacing, size: s.fontSize };
    });
  expect(families(heading.family)[0]).toBe("Onest");
  expect(heading.weight).toBe("600");
  expect(Number(heading.tracking.replace("px", "")) / Number(heading.size.replace("px", ""))).toBeCloseTo(
    -0.01,
    3,
  );
  expect(
    await page.evaluate(
      (font) => document.fonts.check(font, "Гроші"),
      `${heading.weight} ${heading.size} "Onest"`,
    ),
  ).toBe(true);
});

test("DS-08@ds AC2: in design v2 amounts in a column have equal-width digits, so their commas line up", async ({
  page,
}) => {
  await page.goto(`/?design=v2#${GALLERY_TOKENS_PATH}`);
  await settle(page);
  const widths = await page.evaluate(async () => {
    const column = document.createElement("div");
    column.className = "ws-text-amount-s";
    document.body.append(column);
    const face = getComputedStyle(column);
    await document.fonts.load(`${face.fontWeight} ${face.fontSize} "Onest"`, "0123456789");
    const rows = ["1 111,11", "8 888,88", "4 040,07"].map((text) => {
      const row = document.createElement("span");
      row.textContent = text;
      row.style.display = "block";
      row.style.inlineSize = "max-content";
      column.append(row);
      return row;
    });
    const out = {
      family: getComputedStyle(column).fontFamily,
      numeric: getComputedStyle(column).fontVariantNumeric,
      tabular: rows.map((r) => r.getBoundingClientRect().width),
      proportional: [] as number[],
    };
    column.style.fontVariantNumeric = "proportional-nums";
    out.proportional = rows.map((r) => r.getBoundingClientRect().width);
    column.remove();
    return out;
  });
  expect(widths.family.startsWith('"Onest"') || widths.family.startsWith("Onest")).toBe(true);
  expect(widths.numeric).toBe("tabular-nums");
  expect(new Set(widths.tabular.map((w) => w.toFixed(2))).size).toBe(1);
  // Onest's own digits are proportional: the equal widths come from `tnum`, not from the font's defaults.
  expect(new Set(widths.proportional.map((w) => w.toFixed(2))).size).toBeGreaterThan(1);
});
