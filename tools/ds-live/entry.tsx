// Створено: 2026-12-22 · Оновлено: 2026-12-24
// The live design system (owner 2026-12-22): one classic script for the artifact «Willowsum — дизайн-система v2».
// It carries its own React and draws one /gallery/ section per card, the same code the app ships. The artifact's
// theme switch names a theme (`light`, `dark`, `v1-light`, `v1-dark`); `mount` turns it into the app's two
// attributes, `data-design` (v1 | v2) and `data-theme` (light | dark), and redraws when the switch changes.
import { StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider, ThemeProvider } from "@willowsum/ui";
import "@willowsum/ui/fonts.css";
import "@willowsum/ui/styles.css";
import "../../apps/web/src/app.css";
import { GalleryTokensPage } from "../../apps/web/src/pages/GalleryTokensPage.tsx";
// @ts-expect-error virtual module written by tools/ds-live/index.mjs: [{ id, name, part?, hide? }] for every card
import { SECTIONS } from "virtual:ds-sections";

type Design = "v1" | "v2";
type Theme = "light" | "dark";

/** The artifact's theme id → the app's version and theme. Anything unknown draws v2 light, the main version. */
export function themeOf(frameTheme: string | null): { design: Design; theme: Theme } {
  const v1 = frameTheme?.startsWith("v1-") ?? false;
  const dark = frameTheme === "dark" || frameTheme === "v1-dark";
  return { design: v1 ? "v1" : "v2", theme: dark ? "dark" : "light" };
}

const html = document.documentElement;
const mounts: { el: HTMLElement; id: string; root: Root }[] = [];
let watching: MutationObserver | null = null;
let frameTheme = html.getAttribute("data-theme");

function draw(target: { el: HTMLElement; id: string; root: Root }) {
  const { design, theme } = themeOf(frameTheme);
  html.setAttribute("data-design", design);
  // A subtree with both attributes draws that version and theme (packages/ui tokens.css `:not(:root)` blocks); on
  // <body>, dialogs and menus that open in a portal get them too.
  document.body.setAttribute("data-design", design);
  document.body.setAttribute("data-theme", theme);
  try {
    localStorage.setItem("ws-theme", theme);
  } catch {
    // No storage: ThemeProvider follows the device, the body attributes still hold.
  }
  target.el.setAttribute("data-ds-section", target.id);
  flushSync(() =>
    target.root.render(
      <StrictMode>
        <I18nProvider initialLocale="uk">
          <ThemeProvider>
            <HideAmountsProvider initialHidden={false}>
              <GalleryTokensPage />
            </HideAmountsProvider>
          </ThemeProvider>
        </I18nProvider>
      </StrictMode>,
    ),
  );
}

/** ThemeProvider writes the root's data-theme; the artifact owns that attribute, so it is put back. */
function restoreFrameTheme() {
  if (frameTheme === null) html.removeAttribute("data-theme");
  else html.setAttribute("data-theme", frameTheme);
  watching?.takeRecords();
}

function watch() {
  if (watching) return;
  watching = new MutationObserver(() => {
    const now = html.getAttribute("data-theme");
    if (now === frameTheme) return;
    frameTheme = now;
    for (const m of mounts) {
      m.root.unmount();
      m.root = createRoot(m.el);
      draw(m);
    }
    restoreFrameTheme();
  });
  watching.observe(html, { attributes: true, attributeFilter: ["data-theme"] });
}

type Card = { id: string; name: string; part?: number; hide?: string[] };

/**
 * Draws the gallery section `id` (`g-button`, …) into `el`: the whole section, or for a split one its `part` (−1: the
 * whole of it, for the build's own check).
 */
export function mount(el: HTMLElement, id: string, part = 0) {
  const cards = (SECTIONS as Card[]).filter((s) => s.id === id);
  if (!cards.length) throw new Error(`unknown gallery section ${id}`);
  const hidden = cards.find((c) => c.part === part)?.hide ?? [];
  const style = document.createElement("style");
  // Only the card's own section shows; the rest of the page stays mounted but hidden, so the demos keep their state.
  style.textContent =
    `[data-ds-section="${id}"] .gallery > :not(.gallery-section:has(> h2#${id})) { display: none !important; }` +
    hidden.map((h) => `[data-ds-section="${id}"] .gallery-section ${h} { display: none !important; }`).join("") +
    `[data-ds-section="${id}"] .gallery { padding: 16px; max-width: none; }` +
    `body { margin: 0; background: var(--ws-surface-100); color: var(--ws-ink); }`;
  document.head.appendChild(style);
  const target = { el, id, root: createRoot(el) };
  mounts.push(target);
  watch();
  draw(target);
  restoreFrameTheme();
}

export { SECTIONS };
export const themes = themeOf;

/** One entry per card, named as in the bundle header (`Button`, `TableVariants`, …): `Willowsum.Button(el)`. */
export const cards: Record<string, (el: HTMLElement) => void> = Object.fromEntries(
  (SECTIONS as Card[]).map((s) => [s.name, (el: HTMLElement) => mount(el, s.id, s.part)]),
);
