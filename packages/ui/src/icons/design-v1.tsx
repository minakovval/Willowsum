import { createElement, isValidElement, type ReactNode } from "react";
import { isBadge, PART } from "./registry.ts";
import { ICON_SVG_V1 } from "./registry-v1.generated.ts";

/**
 * Design v1 icons, frozen (release ds, row C2a prep; decision log 2026-12-20-ds-c1-tokens: «v1 без змін» until the
 * version switch at the end of the release). Design v1 draws its glyphs from `svg-v1/` (`registry-v1.generated.ts`)
 * with the line and drawing code below, copied from `Icon.tsx` as main drew them before row C2a: a 1.25 px absolute
 * line (CMP-33@PoC «Стиль»), solid 2.5 px dots (DS-12@PoC item 2), composed glyphs at 75 % with a badge (DS-12 item 5).
 * A new icon set changes `svg/`, `Icon.tsx` and `tokens/layout.ts` only; nothing here.
 *
 * There is no React design context: the version is the nearest `[data-design]` ancestor (`tokens/design.ts`), and a
 * v1 gallery frame can sit inside a v2 root. So the choice is CSS (`components.css`, «design v1 icons»): when the v1
 * drawing of an icon differs from the current one, the icon holds both, `.ws-glyph-v1` and `.ws-glyph-main`, and the
 * custom properties set on `[data-design]` (inherited, so the nearest ancestor wins) show one of them. When both draw
 * the same, the icon holds one drawing, as before.
 */

/** CMP-33@PoC «Стиль»: the v1 line, 1.25 px on screen at every size. */
export const V1_STROKE = 1.25;
/** DS-12@PoC item 2: v1 dots are solid, 2.5 px across on screen. */
const V1_DOT = 2.5;

type DrawNode = readonly (readonly [
  tag: string,
  attrs: Readonly<Record<string, string | number | undefined>>,
])[];

const camel = (attr: string) => attr.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const DOT_PATH = /^(M[\d.]+[ ,][\d.]+h\.01)+$/;

/** Node → React elements as v1 draws them: no `fill`, every dot a solid dot that scales with the line `sw`. */
export function drawV1(node: DrawNode, sw: number): ReactNode[] {
  const dot = (V1_DOT * sw) / V1_STROKE;
  return node.map(([tag, attrs], i) => {
    const props: Record<string, unknown> = { key: i };
    for (const [k, v] of Object.entries(attrs)) if (k !== "fill" && k !== PART) props[camel(k)] = v;
    const r = tag === "circle" ? Number(attrs.r) : NaN;
    if (r <= 1) {
      props.r = dot / 4;
      props.strokeWidth = dot / 2;
    }
    if (tag === "path" && DOT_PATH.test(String(attrs.d))) props.strokeWidth = dot;
    return createElement(tag, props);
  });
}

/** v1 composed glyph (DS-12 item 5): parent at 75 % cut back 1.5 px around the badge, badge in the 8 px box. */
function withBadgeV1(parent: DrawNode, badge: DrawNode, id: string, sw: number): ReactNode {
  return (
    <>
      <mask id={id} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
        <rect width="24" height="24" fill="white" />
        <g fill="black" stroke="black" strokeWidth={sw + 3}>
          {drawV1(badge, sw)}
        </g>
      </mask>
      <g mask={`url(#${id})`}>
        <g transform="translate(0.5 0.5) scale(0.75)" strokeWidth={sw / 0.75}>
          {drawV1(parent, sw / 0.75)}
        </g>
      </g>
      {drawV1(badge, sw)}
    </>
  );
}

/** The v1 glyph of `role` with line `sw` (grid units) and mask id `id`; null when v1 has no file for the role. */
export function glyphV1(role: string, id: string, sw: number): ReactNode | null {
  const node = (ICON_SVG_V1 as Readonly<Record<string, DrawNode | undefined>>)[role];
  if (!node) return null;
  const badge = node.filter(isBadge as (el: DrawNode[number]) => boolean);
  if (badge.length === 0) return drawV1(node, sw);
  return withBadgeV1(
    node.filter((el) => !badge.includes(el)),
    badge,
    id,
    sw,
  );
}

/** The v1 line in grid units at `px`: `stroke` (default 1.25) in screen pixels, or as is when not absolute. */
export function strokeV1(px: number, stroke: number | undefined, absoluteStroke = true): number {
  const line = stroke ?? V1_STROKE;
  return absoluteStroke ? Math.round(((line * 24) / px) * 1000) / 1000 : line;
}

/** Two React trees render the same markup (type, key and props, children included). */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  if (!isValidElement(a) || !isValidElement(b) || a.type !== b.type || a.key !== b.key) return false;
  const pa = a.props as Record<string, unknown>;
  const pb = b.props as Record<string, unknown>;
  const keys = Object.keys(pa);
  return keys.length === Object.keys(pb).length && keys.every((k) => k in pb && same(pa[k], pb[k]));
}

/**
 * The content of an icon's `<svg>` for every design: `main` (line `sw`, drawn by `Icon.tsx`) and the v1 drawing
 * `v1(maskId)` with line `v1Sw`. Equal → `main` alone (one drawing, as before); different → both layers, and CSS
 * shows the one of the nearest `[data-design]` (v1 layer: the v1 line on its group).
 */
export function byDesign(
  main: ReactNode,
  sw: number,
  v1: ((maskId: string) => ReactNode | null) | null,
  v1Sw: number,
  id: string,
): ReactNode {
  const v1Same = v1?.(id) ?? null;
  if (v1Same === null || (sw === v1Sw && same(main, v1Same))) return main;
  return (
    <>
      <g className="ws-glyph-v1" strokeWidth={v1Sw}>
        {v1!(`${id}-v1`)}
      </g>
      <g className="ws-glyph-main">{main}</g>
    </>
  );
}
