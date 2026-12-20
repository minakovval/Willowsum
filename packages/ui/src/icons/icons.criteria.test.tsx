import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { render, screen } from "@testing-library/react";
import { Laptop, Shield, ShoppingBag } from "lucide";
import { I18nProvider } from "@willowsum/i18n";
import { AppShell } from "../shell/AppShell.tsx";
import { colors } from "../tokens/color.ts";
import { iconSizes, iconStroke } from "../tokens/layout.ts";
import {
  Icon,
  ICON_GROUPS,
  ICON_NAMES,
  IconSvg,
  POC_ICON_GROUPS,
  PRODUCT_ICONS,
  productIcon,
} from "./Icon.tsx";
import { IconTile } from "./IconTile.tsx";
import { ICON_SVG } from "./registry.generated.ts";

/**
 * CMP-33@poc, DS-12@poc and, from release ds row C2a, CMP-33@ds and DS-12@ds: the icon set, by acceptance criterion.
 * Icon-only buttons: `IconButton.test.tsx`.
 */

const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";

const shellCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/shell.css"),
  "utf8",
);

const svgOf = (el: Element | null) => el!.querySelector("svg")!;
/**
 * The main (v2) drawing of an icon's `<svg>`: an icon whose design v1 drawing differs has two layers, and the v1 layer
 * is frozen (`design-v1.tsx`), so the criteria of this set read `:scope > .ws-glyph-main`; an icon with one drawing has
 * no layer.
 */
const mainOf = (svg: SVGSVGElement): Element => svg.querySelector(":scope > .ws-glyph-main") ?? svg;
/** Line weight on screen: the SVG stroke is in 24-unit grid space, scaled to the rendered size. */
const screenStroke = (svg: SVGSVGElement) =>
  Number(svg.getAttribute("stroke-width")) * (Number(svg.getAttribute("width")) / 24);
const dsOf = (node: readonly (readonly [string, Record<string, unknown>])[]) =>
  node.map(([, a]) => a.d).filter((d): d is string => typeof d === "string");

/** `stroke`: the line on screen in px, or `{ grid }`: the `stroke-width` in grid units. */
function expectSetStyle(svg: SVGSVGElement, stroke: number | { grid: number }) {
  expect(svg.getAttribute("viewBox")).toBe("0 0 24 24");
  if (typeof stroke === "number") expect(screenStroke(svg)).toBeCloseTo(stroke, 2);
  else expect(Number(svg.getAttribute("stroke-width"))).toBe(stroke.grid);
  expect(svg.getAttribute("stroke-linecap")).toBe("round");
  expect(svg.getAttribute("stroke-linejoin")).toBe("round");
  expect(svg.getAttribute("fill")).toBe("none");
  expect(svg.getAttribute("stroke")).toBe("currentColor");
  for (const el of svg.querySelectorAll("[fill]")) {
    if (el === svg) continue;
    expect(el.closest("mask"), "only child-icon masks are filled").not.toBeNull();
  }
}

describe("CMP-33@poc / DS-12@poc icon set", () => {
  it.each(ICON_NAMES)(
    "CMP-33@ds AC1, DS-12@ds AC1: %s — 24 px grid, stroke-width 2 / 1.8 / 1.6 / 1.6 at 16 / 20 / 24 / 32 px (1.6 at 40), round caps and joins, outline, currentColor",
    (name) => {
      for (const [size, grid] of [
        [16, 2],
        [20, 1.8],
        [24, 1.6],
        [32, 1.6],
        [40, 1.6],
      ] as const) {
        expect(iconStroke(size)).toBe(grid);
        expectSetStyle(svgOf(render(<Icon name={name} size={size} />).container), { grid });
      }
    },
  );

  it("CMP-33@ds FR 1, DS-12@ds AC1: «+» and «✓» inside buttons draw 1.5 px; elsewhere, and other icons in buttons, the stroke by size", () => {
    for (const name of ["plus", "check"] as const) {
      for (const size of iconSizes) {
        expectSetStyle(svgOf(render(<Icon name={name} size={size} inButton />).container), 1.5);
        expectSetStyle(svgOf(render(<Icon name={name} size={size} />).container), { grid: iconStroke(size) });
      }
    }
    expectSetStyle(svgOf(render(<Icon name="filter" size={20} inButton />).container), { grid: 1.8 });
  });

  it("DS-12@ds FR 2: dots («ще», «список», «інфо», the board's cash) are solid dots 2.5 px across on screen at every size", () => {
    const withDots = new Set<string>();
    for (const size of iconSizes) {
      const scale = size / 24;
      for (const name of ICON_NAMES) {
        const svg = mainOf(svgOf(render(<Icon name={name} size={size} />).container));
        for (const dot of [...svg.querySelectorAll("circle")].filter(
          (c) => Number(c.getAttribute("r")) <= 1,
        )) {
          withDots.add(name);
          const r = Number(dot.getAttribute("r"));
          const sw = Number(dot.getAttribute("stroke-width"));
          expect(sw, `${name}: the stroke covers the centre, no hole`).toBeGreaterThanOrEqual(2 * r);
          expect((2 * r + sw) * scale, name).toBeCloseTo(2.5, 2);
        }
        for (const p of [...svg.querySelectorAll("path")].filter((el) =>
          /h\.01/.test(el.getAttribute("d")!),
        )) {
          withDots.add(name);
          expect(p.getAttribute("d"), `${name}: a dot path holds dots only`).toMatch(
            /^(M[\d.]+[ ,][\d.]+h\.01)+$/,
          );
          expect(Number(p.getAttribute("stroke-width")) * scale, name).toBeCloseTo(2.5, 2);
        }
      }
    }
    for (const name of ["more", "list", "info", "cash"]) expect(withDots.has(name), name).toBe(true);
  });

  it("CMP-33@poc AC2: an icon in a button with text is 20 px and takes the colour of the button text", () => {
    render(
      <button type="button" className="ws-button ws-button-primary">
        <Icon name="plus" size={20} inButton />
        <span>Додати</span>
      </button>,
    );
    const button = screen.getByRole("button", { name: "Додати" });
    const svg = svgOf(button);
    expect(svg.getAttribute("width")).toBe("20");
    expect(svg.getAttribute("height")).toBe("20");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    // The icon wrapper inherits the button's text colour; only the tones set their own.
    expect(rule(".ws-icon")).toMatch(/color:\s*inherit/);
    expect(button.querySelector(".ws-icon")!.className).toBe("ws-icon");
  });

  it("CMP-33@poc AC4, DS-12@poc AC4, CMP-33@ds AC4: mortgage = the loan glyph at 75 % top left + a house in the bottom-right 8 px box; loan and card differ", () => {
    const mortgage = mainOf(svgOf(render(<Icon name={PRODUCT_ICONS.mortgage} />).container));
    const parent = mortgage.querySelector('g[transform="translate(0.5 0.5) scale(0.75)"]');
    expect(parent, "the parent glyph, scaled to 75 % at the top left").not.toBeNull();
    for (const d of dsOf(ICON_SVG.debts)) expect(parent!.innerHTML).toContain(d);
    // The house badge sits inside x, y 14…22.
    const badge = [...mortgage.querySelectorAll(":scope > path")].map((p) => p.getAttribute("d")!);
    expect(badge).toEqual(["M14 17.5 18 14l4 3.5", "M15 16.5V22h6v-5.5"]);
    expect(mortgage.querySelector("mask"), "the parent is cut back around the badge").not.toBeNull();
    // The house badge is not the full-size house.
    expect(mortgage.innerHTML).not.toContain(dsOf(ICON_SVG.home)[0]);

    const loan = mainOf(svgOf(render(<Icon name={PRODUCT_ICONS.loan} />).container)).innerHTML;
    const card = mainOf(svgOf(render(<Icon name={PRODUCT_ICONS.card} />).container)).innerHTML;
    for (const d of dsOf(ICON_SVG.debts)) expect(loan).toContain(d);
    expect(card).toContain('rx="2"');
    expect(dsOf(ICON_SVG.card).every((d) => card.includes(d))).toBe(true);
    expect(card).not.toBe(loan);
  });

  it("DS-12@poc FR 3: sizes 16, 20, 24 (default), 32 and 40 px; tones ink, ink-muted, brand and on-brand", () => {
    expect(svgOf(render(<Icon name="home" />).container).getAttribute("width")).toBe("24");
    for (const size of [16, 20, 24, 32, 40] as const) {
      const svg = svgOf(render(<Icon name="home" size={size} />).container);
      expect([svg.getAttribute("width"), svg.getAttribute("height")]).toEqual([String(size), String(size)]);
    }
    expect(render(<Icon name="home" />).container.firstElementChild!.className).toBe("ws-icon");
    for (const [tone, token] of [
      ["muted", "ink-muted"],
      ["brand", "brand"],
      ["on-brand", "on-brand"],
    ] as const) {
      expect(render(<Icon name="home" tone={tone} />).container.firstElementChild!.className).toContain(
        `ws-icon-${tone}`,
      );
      expect(rule(`.ws-icon-${tone}`)).toMatch(new RegExp(`color:\\s*var\\(--ws-${token}\\)`));
    }
  });

  it("DS-12@poc FR 8: the current navigation item keeps its icon; it is marked by a darker colour on a tinted background", () => {
    const html = (current: boolean) =>
      render(
        <a className="ws-nav-item" href="#/b" aria-current={current ? "page" : undefined}>
          <Icon name="budget" size={20} />
          <span>Бюджет</span>
        </a>,
      ).container.querySelector("svg")!.innerHTML;
    expect(html(true)).toBe(html(false));
    const current = shellCss.match(/\.ws-nav-item\[aria-current="page"\]\s*\{([^}]*)\}/)![1]!;
    expect(current).toMatch(/background:\s*var\(--ws-surface-300\)/);
    expect(current).toMatch(/color:\s*var\(--ws-brand\)/);
  });

  it("CMP-33@poc AC5, DS-12@poc AC3: a decorative icon next to «Бюджет» in the navigation is not read; only «Бюджет» is", () => {
    render(
      <I18nProvider>
        <AppShell
          sections={[
            {
              id: "planning",
              label: "Планування",
              pages: [{ id: "budget", label: "Бюджет", icon: "budget", href: "#/planning/budget" }],
            },
          ]}
          currentSectionId="planning"
          currentPageId="budget"
          brand={{ href: "#/planning/budget", label: "Willowsum, Бюджет" }}
          add={{ label: "Додати", items: [] }}
          profile={{ name: "Власник", space: "Мій простір", menuLabel: "Меню профілю", items: [] }}
        >
          <p />
        </AppShell>
      </I18nProvider>,
    );
    const link = screen.getByRole("link", { name: "Бюджет" });
    expect(link.textContent).toBe("Бюджет");
    const icon = link.querySelector(".ws-icon")!;
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.getAttribute("role")).toBeNull();
    expect(icon.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("CMP-33@poc «Доступність»: an icon that carries meaning alone is one image with a name", () => {
    expect(screen.queryByRole("img")).toBeNull();
    render(<Icon name="search" label="Пошук" />);
    expect(screen.getByRole("img", { name: "Пошук" })).toBeTruthy();
  });

  it("DS-12@poc AC5, FR 14: a tile with a 24 px icon and a long label in a narrow cell — the icon stays 24 px, the label wraps under it", () => {
    render(
      <div style={{ inlineSize: "64px" }}>
        <IconTile icon="recurring" label="Регулярні платежі і передплати родини" />
      </div>,
    );
    const label = screen.getByText("Регулярні платежі і передплати родини");
    const tile = label.parentElement!;
    const icon = tile.querySelector(".ws-icon")!;
    // Read as the label only.
    expect(tile.textContent).toBe("Регулярні платежі і передплати родини");
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    // The icon keeps 24 px and comes before the label, in a column.
    expect(icon.querySelector("svg")!.getAttribute("width")).toBe("24");
    expect(tile.firstElementChild).toBe(icon);
    expect(rule(".ws-icon-tile")).toMatch(/flex-direction:\s*column/);
    expect(rule(".ws-icon-tile > .ws-icon")).toMatch(/flex:\s*none/);
    // The label wraps inside the cell instead of running over the icon.
    expect(rule(".ws-icon-tile-label")).toMatch(/overflow-wrap:\s*break-word/);
    expect(rule(".ws-icon-tile-label")).toMatch(/max-inline-size:\s*100%/);
    expect(rule(".ws-icon-tile-label")).not.toMatch(/position:\s*absolute|white-space:\s*nowrap/);
  });

  it("DS-12@poc EC1: a product without an icon of its own shows the generic «інше»; known products keep theirs", () => {
    expect(productIcon("brokerage")).toBe("other");
    expect(productIcon("")).toBe("other");
    expect(productIcon("toString")).toBe("other");
    expect(productIcon("card")).toBe("card");
    expect(productIcon("mortgage")).toBe("mortgage");
    const other = render(<IconSvg name={productIcon("brokerage")} px={24} />).container.innerHTML;
    for (const name of ICON_NAMES.filter((n) => n !== "other")) {
      expect(render(<IconSvg name={name} px={24} />).container.innerHTML, `«інше» ≠ ${name}`).not.toBe(other);
    }
  });

  it("DS-12@poc FR 1: one icon, one meaning — no two names draw the same glyph", () => {
    const drawn = new Map<string, string>();
    for (const name of ICON_NAMES) {
      const html = render(<IconSvg name={name} px={24} />).container.innerHTML.replace(/ws-m-[\w-]+/g, "m");
      expect(drawn.get(html), `${name} draws the same as ${drawn.get(html)}`).toBeUndefined();
      drawn.set(html, name);
    }
  });

  it("DS-12@poc FR 4, FR 10: the PoC set — 22 sections, money = card and mortgage, no asset-type, insurance or investment icons", () => {
    expect(POC_ICON_GROUPS.sections).toHaveLength(22);
    expect(POC_ICON_GROUPS.money).toEqual(["card", "mortgage"]);
    const poc = new Set<string>(Object.values(POC_ICON_GROUPS).flat());
    for (const name of ICON_GROUPS.assetTypes) expect(poc.has(name), name).toBe(false);
    for (const name of ICON_NAMES.filter((n) => /^(insurance-|investment-)/.test(n))) {
      expect(poc.has(name), name).toBe(false);
    }
    // List parameters are sliders, never «…».
    expect(poc.has("options")).toBe(true);
    expect(poc.has("columns")).toBe(true);
  });

  it("DS-12@poc FR 1, FR 4: the goal glyphs plane, bag, laptop and shield are in the PoC set: the board's plane (C2a part 1), Lucide's shopping-bag, laptop and shield", () => {
    const poc = new Set<string>(Object.values(POC_ICON_GROUPS).flat());
    expect(poc.has("plane")).toBe(true);
    const html = render(<IconSvg name="plane" px={24} />).container.innerHTML;
    for (const d of dsOf(ICON_SVG.plane)) expect(html).toContain(d);
    const lucide = { bag: ShoppingBag, laptop: Laptop, shield: Shield } as const;
    for (const [name, node] of Object.entries(lucide)) {
      expect(poc.has(name), name).toBe(true);
      const html = render(<IconSvg name={name as keyof typeof lucide} px={24} />).container.innerHTML;
      for (const d of dsOf(node)) expect(html, name).toContain(d);
    }
  });
});

const tokensCss = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../styles/tokens.css"),
  "utf8",
);
/** The markup of a composed glyph: its parent group at 75 % and the paths drawn after it (the badge). */
const composed = (name: (typeof ICON_NAMES)[number]) => {
  const svg = mainOf(svgOf(render(<Icon name={name} />).container));
  return {
    parent: svg.querySelector('g[mask] > g[transform="translate(0.5 0.5) scale(0.75)"]')?.innerHTML ?? "",
    badge: [...svg.querySelectorAll(":scope > path, :scope > circle, :scope > rect")].map(
      (el) => el.outerHTML,
    ),
    mask: svg.querySelector("mask"),
  };
};

describe("CMP-33@ds / DS-12@ds icon set (release ds, row C2a part 1)", () => {
  it("CMP-33@ds AC5, DS-12@ds AC4: five insurance kinds = the insured object at 75 % + one and the same shield badge bottom right; plain insurance = a shield with «✓»", () => {
    const kinds = ICON_GROUPS.moneyAndCover.filter((n) => n.startsWith("insurance-"));
    expect(kinds).toEqual([
      "insurance-health",
      "insurance-life",
      "insurance-home",
      "insurance-vehicle",
      "insurance-travel",
    ]);
    const objects = {
      "insurance-home": "home",
      "insurance-vehicle": "vehicle",
    } as const;
    const badges = new Set<string>();
    for (const kind of kinds) {
      const { parent, badge, mask } = composed(kind);
      expect(parent, `${kind}: the object, scaled to 75 % at the top left`).not.toBe("");
      expect(mask, `${kind}: the object is cut back around the badge`).not.toBeNull();
      badges.add(badge.join(""));
      if (kind in objects) {
        for (const d of dsOf(ICON_SVG[objects[kind as keyof typeof objects]]))
          expect(parent, kind).toContain(d);
      }
    }
    expect(badges.size, "one shield badge for every kind").toBe(1);
    const [shield] = [...badges];
    // The badge is a shield in the bottom-right box (x 14.4…21.6, y 13.2…21.3), not a sign inside a shield.
    expect(shield).toContain('d="M18 13.2 14.4 14.5v2.6c0 2.3 1.6 3.7 3.6 4.2 2-.5 3.6-1.9 3.6-4.2v-2.6Z"');
    // Health, life, travel: the board's medical kit, heart and suitcase (owner, 2026-12-20, «Як на дошці»).
    expect(composed("insurance-health").parent).toContain('d="M12 10.5v8M8 14.5h8"');
    expect(composed("insurance-life").parent).toContain(
      'd="M12 22S3 16.5 3 10.5a5 5 0 0 1 9-2 5 5 0 0 1 9 2c0 6-9 11.5-9 11.5Z"',
    );
    expect(composed("insurance-travel").parent).toContain('d="M8 8V5h8v3M8 8v14M16 8v14"');
    expect(composed("insurance-travel").parent, "travel is no plane any more").not.toContain(
      dsOf(ICON_SVG.plane)[0],
    );

    const plain = mainOf(svgOf(render(<Icon name="insurance" />).container));
    expect(plain.querySelector("mask"), "plain insurance is no composed glyph").toBeNull();
    expect([...plain.querySelectorAll("path")].map((p) => p.getAttribute("d"))).toEqual(
      dsOf(ICON_SVG.insurance),
    );
    expect(dsOf(ICON_SVG.insurance)[1], "the «✓» inside the shield").toMatch(/^m8\.5 12/);
  });

  it("DS-12@ds AC4: public and private investments = the investments glyph at 75 % + a globe / a padlock bottom right; mortgage = debts + a house", () => {
    for (const [name, parent] of [
      ["investment-public", "investments"],
      ["investment-private", "investments"],
      ["mortgage", "debts"],
    ] as const) {
      const c = composed(name);
      for (const d of dsOf(ICON_SVG[parent])) expect(c.parent, name).toContain(d);
      expect(c.mask, name).not.toBeNull();
      expect(c.badge.length, name).toBeGreaterThan(0);
    }
    expect(composed("investment-public").badge.join("")).toMatch(/<circle cx="18" cy="18" r="4"/);
    expect(composed("investment-private").badge.join("")).toMatch(
      /<rect x="14" y="17.5" width="8" height="4.5"/,
    );
    expect(composed("investment-public").badge).not.toEqual(composed("investment-private").badge);
  });

  it("CMP-33@ds AC6, DS-12@ds AC7: in the dark theme an icon in `ink` text takes F6F1E8 — currentColor, no colour of its own, no separate files", () => {
    // Dark `ink` is F6F1E8 (chosen dark theme and «Як у системі»).
    for (const block of [
      tokensCss.match(/\[data-theme="dark"\]\s*\{([^}]*)\}/)![1]!,
      tokensCss.match(/:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/)![1]!,
    ]) {
      expect(block).toContain(`--ws-ink: ${colors.ink.dark};`);
    }
    // The icon inherits the text colour; its tones are theme tokens, never literals.
    expect(rule(".ws-icon")).toMatch(/color:\s*inherit/);
    for (const tone of ["muted", "brand", "on-brand"])
      expect(rule(`.ws-icon-${tone}`)).toMatch(/color:\s*var\(--ws-/);
    // Every glyph draws in currentColor only: no stroke or fill of its own outside the cut-out masks.
    for (const name of ICON_NAMES) {
      for (const theme of ["light", "dark"] as const) {
        const { container } = render(
          <p data-theme={theme} style={{ color: "var(--ws-ink)" }}>
            <Icon name={name} />
          </p>,
        );
        const svg = svgOf(container);
        expect(svg.getAttribute("stroke"), name).toBe("currentColor");
        for (const el of svg.querySelectorAll("[stroke], [fill], [color], [style]")) {
          if (el === svg) continue;
          expect(el.closest("mask"), `${name}: ${el.outerHTML}`).not.toBeNull();
        }
        expect(container.querySelector(".ws-icon")!.getAttribute("style"), name).toBeNull();
        container.remove();
      }
    }
  });
});
