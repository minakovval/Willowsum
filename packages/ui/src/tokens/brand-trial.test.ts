// @vitest-environment node
/**
 * Release ds, Definition of Done (docs/plans/release-ds.md): a trial change of the brand colour in the token source
 * changes every screen and the gallery, no component test fails, only the token tests do. Proved without a nested test
 * run: (1) the real generator, given a trial brand value, changes `--ws-brand` and nothing else, so the only other
 * values that move are the ones that refer to it; (2) no screen, gallery, component or component test writes a brand
 * colour down, so none of them can keep the old colour or fail on the new one. Nothing here names the default design.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { brandColors, COLOR_TOKEN_NAMES, THEMES, type ThemeName } from "./color.ts";
import { buildTokensCss, CSS_PREFIX, DERIVED_COLOR_TOKENS } from "./css.ts";
import { designOverrides, DESIGNS, designTokens, type DesignName, type DesignSource } from "./design.ts";

// ---------------------------------------------------------------------------------------------------------------------
// 1. The generator

const current = (design: DesignName, theme: ThemeName) => designTokens(design).colors.brand[theme];
/** One trial value per distinct current value, so designs and themes that share a colour keep sharing it. */
const trial = new Map(
  [...new Set(DESIGNS.flatMap((d) => THEMES.map((t) => current(d, t))))].map((value, i) => [
    value,
    `#${(0x7a017a + i).toString(16).toUpperCase()}`,
  ]),
);
const trialSource = Object.fromEntries(
  DESIGNS.map((d) => {
    const brand = { light: trial.get(current(d, "light"))!, dark: trial.get(current(d, "dark"))! };
    return [d, { ...designOverrides[d], colors: { ...designOverrides[d].colors, brand } }];
  }),
) as unknown as DesignSource;

const before = buildTokensCss();
const after = buildTokensCss(trialSource);

/** The declarations of the block with exactly this selector (empty when the generator writes no such block). */
function blockOf(css: string, selector: string): Map<string, string> {
  const at = `\n${css}`.indexOf(`\n${selector} {\n`);
  if (at < 0) return new Map();
  const body = css.slice(at, css.indexOf("\n}", at));
  return new Map([...body.matchAll(/^ {2}--ws-([\w-]+): (.*);$/gm)].map((m) => [m[1]!, m[2]!]));
}

/** What an element of this design and theme computes: the theme block, then the design's own values, `var()` resolved. */
function computed(css: string, design: DesignName, theme: ThemeName): Map<string, string> {
  const themeSelector = theme === "light" ? ':root,\n[data-theme="light"]' : '[data-theme="dark"]';
  const raw = new Map([
    ...blockOf(css, themeSelector),
    ...blockOf(css, `[data-design="${design}"][data-theme="${theme}"]:not(:root)`),
  ]);
  const resolve = (value: string): string =>
    value.replace(new RegExp(`var\\(${CSS_PREFIX}([\\w-]+)\\)`, "g"), (all, name: string) =>
      raw.has(name) ? resolve(raw.get(name)!) : all,
    );
  return new Map([...raw].map(([name, value]) => [name, resolve(value)]));
}

/** `brand` and every derived token that refers to it, directly or through another derived token. */
function followers(): string[] {
  const names = new Set(["brand"]);
  for (let grown = true; grown;) {
    grown = false;
    for (const [name, value] of DERIVED_COLOR_TOKENS) {
      if (!names.has(name) && [...names].some((n) => value.includes(`var(${CSS_PREFIX}${n})`))) {
        names.add(name);
        grown = true;
      }
    }
  }
  return [...names].sort();
}

describe("release ds DoD: a trial brand colour through the token generator", () => {
  it("changes the `--ws-brand` declarations and not one other line of the generated CSS", () => {
    const a = before.split("\n");
    const b = after.split("\n");
    expect(b).toHaveLength(a.length);
    const changed = a.flatMap((line, i) => (line === b[i] ? [] : [[line, b[i]!] as const]));
    const declared = a.filter((line) => line.trim().startsWith(`${CSS_PREFIX}brand:`));
    expect(declared.length).toBeGreaterThanOrEqual(THEMES.length);
    expect(changed.map(([line]) => line)).toEqual(declared);
    for (const [was, now] of changed) {
      const value = /: (.*);$/.exec(was)![1]!;
      expect(now).toBe(was.replace(value, trial.get(value)!));
    }
  });

  it.each(DESIGNS.flatMap((d) => THEMES.map((t) => [d, t] as const)))(
    "%s %s: `brand` and the tokens derived from it change, every other token keeps its value",
    (design, theme) => {
      const a = computed(before, design, theme);
      const b = computed(after, design, theme);
      expect(a.size).toBeGreaterThan(COLOR_TOKEN_NAMES.length);
      expect([...b.keys()]).toEqual([...a.keys()]);
      expect(b.get("brand")).toBe(trial.get(current(design, theme)));
      expect([...a.keys()].filter((n) => a.get(n) !== b.get(n)).sort()).toEqual(followers());
      // The primary chart series follows without a colour of its own; the mark takes its colours from brand/, not from
      // this token.
      expect(followers()).toContain("chart-1");
      expect(followers().filter((n) => n.startsWith("mark-"))).toEqual([]);
    },
  );
});

// ---------------------------------------------------------------------------------------------------------------------
// 2. No brand colour written outside the tokens

type Rgb = readonly [number, number, number];
const fromHex = (hex: string): Rgb => {
  const full = hex.length < 6 ? [...hex.slice(0, 3)].map((c) => c + c).join("") : hex;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as unknown as Rgb;
};

/** Every `brand*` colour of every design and theme. */
const BRAND: readonly Rgb[] = DESIGNS.flatMap((d) =>
  Object.entries(designTokens(d).colors)
    .filter(([name]) => /^brand(-|$)/.test(name))
    .flatMap(([, token]) => THEMES.map((t) => fromHex(token[t].slice(1)))),
);

function toHsl([r, g, b]: Rgb): Rgb {
  const [max, min] = [Math.max(r, g, b) / 255, Math.min(r, g, b) / 255];
  const l = (max + min) / 2;
  const d = max - min;
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const [rn, gn, bn] = [r / 255, g / 255, b / 255];
  const sector =
    d === 0 ? 0 : max === rn ? (gn - bn) / d : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
  return [(sector * 60 + 360) % 360, s * 100, l * 100];
}

/** The brand colours written in `text` as hex (also URL-encoded), `rgb()` or `hsl()`, with any alpha. */
function brandLiterals(text: string, palette: readonly Rgb[] = BRAND): string[] {
  const near = (c: Rgb, tolerance: number, of: readonly Rgb[] = palette) =>
    of.some((b) => b.every((v, i) => Math.abs(v - c[i]!) <= tolerance));
  const found: string[] = [];
  for (const m of text.matchAll(/(?:#|%23)([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])/gi))
    if (near(fromHex(m[1]!), 0)) found.push(m[0]);
  for (const m of text.matchAll(/\b(rgb|hsl)a?\(([^()]*)\)/gi)) {
    const [x, y, z] = m[2]!
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map((part) => ({ n: parseFloat(part), percent: part.endsWith("%") }));
    if (!x || !y || !z) continue;
    const isHsl = m[1]!.toLowerCase() === "hsl";
    // `hsl()` is written rounded to whole degrees and percents, so it is compared in that notation.
    const colour = (isHsl
      ? [x.n, y.n, z.n]
      : [x, y, z].map((c) => Math.round(c.percent ? c.n * 2.55 : c.n))) as unknown as Rgb;
    if (isHsl ? near(colour, 1, palette.map(toHsl)) : near(colour, 0)) found.push(m[0]);
  }
  return found;
}

const root = fileURLToPath(new URL("../../../../", import.meta.url));
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === "node_modules" ? [] : walk(join(dir, e.name))) : [join(dir, e.name)],
  );
const files = [
  ...["apps/web/src", "apps/web/public", "apps/web/e2e", "packages/ui/src"].flatMap((d) =>
    walk(join(root, d)),
  ),
  join(root, "apps/web/index.html"),
]
  .filter((f) => /\.(tsx?|jsx?|mjs|css|svg|html|json|webmanifest)$/.test(f))
  .map((f) => relative(root, f));

/** Where colour values live (the source and what is generated from it); `design.ts` holds per-design values. */
const TOKEN_SOURCES = ["color.ts", "design.ts", "elevation.ts"].map((f) => `packages/ui/src/tokens/${f}`);
const GENERATED = ["packages/ui/src/styles/tokens.css", "packages/ui/src/tokens/mark.generated.ts"];
/** Files that must write a brand colour down, each with the reason. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  "apps/web/public/favicon.svg": "the tab icon is a file the browser draws without the page's CSS variables",
  "packages/ui/src/brand/assets/app-icon.svg":
    "DS-02 FR 5: brand file for use outside the interface, fixed colours",
  "packages/ui/src/brand/assets/mark-light.svg": "DS-02 FR 5: brand file, fixed light-theme colours",
  "packages/ui/src/brand/assets/mark-dark.svg": "DS-02 FR 5: brand file, fixed dark-theme colours",
  "packages/ui/src/brand/assets/mark-mono.svg": "DS-02: brand file, the one-colour navy mark",
  "apps/web/e2e/ugly-theme.spec.ts": "a deliberate hard-coded colour: the probe that the ugly theme reports",
};

const isTest = (f: string) => /\.test\.[a-z]+$|\/e2e\/|\/test-utils\/|__snapshots__/.test(f);
/** The token tests are the place where the values are pinned: a brand change is meant to fail them. */
const isTokenTest = (f: string) => f.startsWith("packages/ui/src/tokens/");

const read = (f: string) => readFileSync(join(root, f), "utf8");
/** A string literal (kept), else a comment (dropped): `"**\/v1/**"` opens no comment. */
const STRING_OR_COMMENT =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|(?<![:\\])\/\/.*$/gm;
const strip = (text: string) => text.replace(STRING_OR_COMMENT, (_all, literal?: string) => literal ?? "");
/** Code without comments and test titles: neither draws anything nor asserts anything. */
const code = (f: string) =>
  strip(read(f)).replace(
    /(["'`])(?:\\.|(?!\1)[^\\\n])*\1(?=\s*,\s*(?:async\s*)?(?:\([^()]*\)|\w+)\s*=>)/g,
    '""',
  );

const offenders = (list: readonly string[]) =>
  list.flatMap((f) => brandLiterals(code(f)).map((literal) => `${f}: ${literal}`));

describe("release ds DoD: the brand colour is written only in the token source", () => {
  it("the scan finds a brand colour in every notation", () => {
    const [r, g, b] = BRAND[0]!;
    const hex = [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
    const max = Math.max(r, g, b) / 255;
    const min = Math.min(r, g, b) / 255;
    const l = (max + min) / 2;
    const s = (max - min) / (1 - Math.abs(2 * l - 1));
    const [rn, gn, bn] = [r / 255, g / 255, b / 255];
    const sector =
      max === rn
        ? (gn - bn) / (max - min)
        : max === gn
          ? (bn - rn) / (max - min) + 2
          : (rn - gn) / (max - min) + 4;
    const hsl = `hsl(${(((sector * 60) % 360) + 360) % 360}, ${s * 100}%, ${l * 100}%)`;
    for (const literal of [
      `#${hex}`,
      `#${hex.toUpperCase()}80`,
      `%23${hex}`,
      `rgb(${r}, ${g}, ${b})`,
      `rgba(${r} ${g} ${b} / 45%)`,
      hsl,
      hsl.replace(/[\d.]+/g, (n) => String(Math.round(Number(n)))),
    ])
      expect(brandLiterals(`color: ${literal};`), literal).toHaveLength(1);
  });

  it("the scan reads past `/*` inside a string", () => {
    const text = 'a("**/v1/**"); /* note */ const c = "kept"; // tail\nb("image/*"); d(); /** doc */';
    expect(strip(text)).toBe('a("**/v1/**");  const c = "kept"; \nb("image/*"); d(); ');
  });

  it("no screen, gallery or component writes a brand colour (apps/web, packages/ui)", () => {
    const sources = files.filter(
      (f) => !isTest(f) && !TOKEN_SOURCES.includes(f) && !GENERATED.includes(f) && !(f in EXCEPTIONS),
    );
    expect(sources.some((f) => /^apps\/web\/src\/pages\/Gallery\w*\.tsx$/.test(f))).toBe(true);
    expect(sources.some((f) => f.endsWith(".css"))).toBe(true);
    expect(offenders(sources)).toEqual([]);
  });

  it("each exception still writes a brand colour, and no screen or component imports the brand files", () => {
    // Against the named brand colours too: these files keep theirs when the `brand` token alone changes.
    const named = [...BRAND, ...Object.values(brandColors).map((hex) => fromHex(hex.slice(1)))];
    for (const f of Object.keys(EXCEPTIONS))
      expect(brandLiterals(code(f), named).length, `${f}: ${EXCEPTIONS[f]}`).toBeGreaterThan(0);
    // By file name: a module inside `brand/` imports them as "./assets/…".
    const brandFile = /assets\/(?:app-icon|mark-(?:light|dark|mono))\.svg/;
    const importers = files.filter(
      (f) => !isTest(f) && /\.(tsx?|jsx?|mjs|css|html)$/.test(f) && brandFile.test(code(f)),
    );
    expect(importers).toEqual([]);
    // The exception covers one deliberate colour, not the whole file.
    expect(brandLiterals(code("apps/web/e2e/ugly-theme.spec.ts"))).toEqual([brandColors.blue]);
  });

  it("no screen, gallery or component takes a brand value from the token objects instead of `var(--ws-…)`", () => {
    const value = /\bbrandColors\b|\bcolors(?:\.brand\b|\[["'`]brand)/;
    const takers = files.filter(
      (f) => !isTest(f) && !f.startsWith("packages/ui/src/tokens/") && value.test(code(f)),
    );
    expect(takers).toEqual([]);
  });

  it("no component test writes a brand colour: only the token tests can fail on a new one", () => {
    const tests = files.filter((f) => isTest(f) && !isTokenTest(f) && !(f in EXCEPTIONS));
    expect(tests.length).toBeGreaterThan(100);
    expect(offenders(tests)).toEqual([]);
  });
});
