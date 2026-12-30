/**
 * Two measurable rules of the UX guide on a rendered page (docs/design/ux-guide.md 13.6, 13.7, 15.4; owner 2026-12-30:
 * «так, додати автоматичні перевірки та другого агента»). Geometry does not depend on the theme (a11y-v2.ts runs this in
 * the light theme only).
 *
 * `findTargetProblems` runs inside the page (Playwright serialises it), so it is self-contained. Checked are the visible,
 * enabled interactive elements: native controls and the interactive ARIA roles. It scrolls the page.
 *
 * - `target` (DS-14@ds FR 7, AC8; NFR-08@ds): the real hit area is at least 44 × 44 CSS px. An area under a 42.4 px
 *   square is a finding; one that holds it but not a 43.6 px square is `borderline` (text width differs by machine, so it
 *   is not judged). The visible control may be smaller (an invisible `::after` extends it), so the area is probed with
 *   `elementFromPoint`, not read from the box; a press on the control's `<label>` counts.
 * - `hint` (CMP-25, CMP-59): a button or link that shows only an icon has our tooltip (`aria-describedby` to a
 *   `role="tooltip"` element); a native `title` alone is not one.
 *
 * Exempt:
 * - what cannot be pressed now: disabled, `inert`, behind a modal dialog, or invisible at rest (`visibility: hidden`,
 *   `opacity: 0`, e.g. a row action shown on hover). A field hidden that way but drawn by its `<label>` is checked
 *   through the label;
 * - target only: a link inside running text (WCAG 2.5.8 inline exception) and a skip link kept off screen until focused;
 * - hint only: a button whose own popover is open (`aria-expanded="true"` with `aria-haspopup`, or the «i» button), as
 *   its tooltip is off then so it does not cover the popover.
 */
export interface TargetProblem {
  readonly kind: "target" | "hint";
  /** A short path to the element, e.g. `main > form > button.ws-button`. */
  readonly element: string;
  /** What the element is, for the failure message. */
  readonly detail: string;
  /** A hit area between the two probed squares: tolerated if the baseline lists it, not reported if it does not. */
  readonly borderline?: boolean;
}

export function findTargetProblems(): TargetProblem[] {
  const INTERACTIVE = [
    "a[href]",
    "button",
    "input:not([type='hidden'])",
    "select",
    "textarea",
    "summary",
    ...[
      "button",
      "link",
      "checkbox",
      "switch",
      "radio",
      "tab",
      "menuitem",
      "menuitemcheckbox",
      "menuitemradio",
      "option",
      "combobox",
      "slider",
      "spinbutton",
      "textbox",
      "searchbox",
      "treeitem",
    ].map((role) => `[role='${role}']`),
  ].join(", ");
  /** Halves of the two probed squares, 42.4 and 43.6 px: the width of a tab's text differs by up to 0.8 px by machine. */
  const HALF_FAIL = 21.2;
  const HALF_PASS = 21.8;

  const problems: TargetProblem[] = [];
  const describe = (el: Element) => {
    const parts: string[] = [];
    for (let e: Element | null = el; e && e !== document.body && parts.length < 4; e = e.parentElement) {
      const cls = [...e.classList]
        .slice(0, 2)
        .map((c) => `.${c}`)
        .join("");
      parts.unshift(`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${cls}`);
    }
    return parts.join(" > ");
  };
  const name = (el: Element) =>
    (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
  const shown = (el: Element) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  /** Painted larger than the 1 px box of text kept for screen readers. */
  const drawn = (el: Element) => {
    const r = el.getBoundingClientRect();
    return shown(el) && r.width > 1 && r.height > 1;
  };
  const labelsOf = (el: Element): Element[] => [...((el as HTMLInputElement).labels ?? [])];
  const modals = [...document.querySelectorAll("dialog:modal, [aria-modal='true']")].filter(drawn);
  const behindDialog = (el: Element) =>
    modals.length > 0 &&
    !modals.some((m) => m.contains(el)) &&
    // A list or a menu the dialog opened lives in a portal beside it.
    el.closest("[role='listbox'], [role='menu'], [role='dialog'], [popover]") === null;

  const inRunningText = (el: Element) => {
    if (!el.matches("a[href], [role='link']") || getComputedStyle(el).display !== "inline") return false;
    let block = el.parentElement;
    while (block && getComputedStyle(block).display === "inline") block = block.parentElement;
    if (!block) return false;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      if (/\p{L}/u.test(node.textContent ?? "") && !node.parentElement?.closest(INTERACTIVE)) return true;
    return false;
  };

  /** Whether a press at the point reaches the element: itself, what is drawn inside it, or its label. */
  const reaches = (el: Element, labels: readonly Element[], x: number, y: number) => {
    const hit = document.elementFromPoint(x, y);
    if (!hit) return false;
    const owner = hit.closest(INTERACTIVE);
    if (owner === el) return true;
    return labels.some((l) => l.contains(hit) && (owner === null || owner.contains(l)));
  };

  const hitAreaFits = (el: Element, half: number) => {
    /** A diagonal probe stays inside the rounded corner of a control (radius up to half its height). */
    const inner = half * 0.7;
    /** The centre, the middle of each side and the four corners of the square. */
    const probes: readonly [number, number][] = [
      [0, 0],
      ...[-1, 1].flatMap((i): [number, number][] => [
        [i * half, 0],
        [0, i * half],
        [i * inner, inner],
        [i * inner, -inner],
      ]),
    ];
    const labels = labelsOf(el).filter(drawn);
    const anchor = drawn(el) ? el : labels[0];
    if (!anchor) return true;
    anchor.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
    const rects = [el, ...labels].filter(drawn).map((e) => e.getBoundingClientRect());
    const union = {
      left: Math.min(...rects.map((r) => r.left)),
      right: Math.max(...rects.map((r) => r.right)),
      top: Math.min(...rects.map((r) => r.top)),
      bottom: Math.max(...rects.map((r) => r.bottom)),
    };
    // Where a 44 px square may lie: around the centre of each box, and in from the sides of a large one.
    const centres: [number, number][] = [];
    for (const r of [...rects, union]) {
      const xs = [(r.left + r.right) / 2];
      const ys = [(r.top + r.bottom) / 2];
      if (r.right - r.left > 2 * half) xs.push(r.left + half + 0.1, r.right - half - 0.1);
      if (r.bottom - r.top > 2 * half) ys.push(r.top + half + 0.1, r.bottom - half - 0.1);
      for (const x of xs) for (const y of ys) centres.push([x, y]);
    }
    return centres.some(([x, y]) => probes.every(([dx, dy]) => reaches(el, labels, x + dx, y + dy)));
  };

  const iconOnly = (el: Element) => {
    if (!el.matches("button, a[href], [role='button'], [role='link']") || !drawn(el)) return false;
    let glyph = false;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      const text = (node.textContent ?? "").trim();
      if (!text || !parent || !drawn(parent)) continue;
      // A word, a number or a currency sign is a visible value; a lone «×», «‹» or «+» is an icon made of a character.
      if (/[\p{L}\p{N}\p{Sc}]/u.test(text)) return false;
      glyph = true;
    }
    const picture = [el, ...el.querySelectorAll("*")].some((e) => {
      if (e.matches("svg, img, canvas")) return drawn(e);
      const style = getComputedStyle(e);
      return (style.maskImage !== "none" || style.backgroundImage.startsWith("url(")) && drawn(e);
    });
    return glyph || picture;
  };
  const hasTooltip = (el: Element) =>
    (el.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .some((id) => document.getElementById(id)?.getAttribute("role") === "tooltip");
  const popoverOpen = (el: Element) =>
    el.getAttribute("aria-expanded") === "true" &&
    (el.hasAttribute("aria-haspopup") || el.classList.contains("ws-icon-button-info"));

  const all = [...document.body.querySelectorAll(INTERACTIVE)];
  // Read before anything scrolls: a route link (`#/…`) scrolled above the window later is not a skip link.
  const skipLinks = new Set(
    all.filter((el) => el.matches("a[href^='#']") && el.getBoundingClientRect().bottom <= 0),
  );

  for (const el of all) {
    if (el.matches(":disabled") || el.closest("[aria-disabled='true'], [inert]") || behindDialog(el))
      continue;
    const byLabel = labelsOf(el).some(drawn);
    if (!drawn(el) && !byLabel) continue;

    if (iconOnly(el) && !hasTooltip(el) && !popoverOpen(el))
      problems.push({
        kind: "hint",
        element: describe(el),
        detail: `«${name(el)}» shows only an icon and has no tooltip`,
      });

    // The larger square first, so an ordinary control is probed once.
    if (skipLinks.has(el) || inRunningText(el) || hitAreaFits(el, HALF_PASS)) continue;
    const borderline = hitAreaFits(el, HALF_FAIL);
    const box = el.getBoundingClientRect();
    problems.push({
      kind: "target",
      element: describe(el),
      detail: `«${name(el)}» (${Math.round(box.width)} × ${Math.round(box.height)} px visible): the hit area is under 44 × 44 px`,
      ...(borderline && { borderline }),
    });
  }
  return problems;
}
