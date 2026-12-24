import { expect, test } from "./fixtures.ts";

/**
 * NFR-08@poc in a real browser (Chromium, 1280 px, light theme), on the design-system gallery: the keyboard
 * and the system motion setting are checked as properties of the rendered page, not of the stylesheet text.
 * Synthetic texts only.
 */
test.use({ viewport: { width: 1280, height: 800 } });

const GALLERY = "/#/gallery/tokens";

/** Seconds of the longest value in a computed `1s, 200ms` list. */
const longest = (list: string) => Math.max(...list.split(",").map((v) => Number(v.trim().replace(/s$/, ""))));

test.describe("NFR-08@poc reduced motion", () => {
  test("NFR-08@poc AC1: with «reduce motion» on, a probe element and every chart element on the gallery animate for no more than 1 ms", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(GALLERY);
    await expect(page.locator('[data-case="bar-trend"] .ws-chart').first()).toBeAttached();
    const measured = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.cssText = "transition: opacity 800ms; animation: ws-spin 800ms infinite;";
      document.querySelector(".ws-chart")!.append(probe);
      const all = [document.body, probe, ...document.querySelectorAll(".ws-chart, .ws-chart *")];
      return {
        reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
        count: all.length,
        worst: all.map((el) => {
          const s = getComputedStyle(el);
          return [s.transitionDuration, s.animationDuration];
        }),
      };
    });
    expect(measured.reduced).toBe(true);
    expect(measured.count).toBeGreaterThan(5);
    for (const [transition, animation] of measured.worst) {
      expect(longest(transition!)).toBeLessThanOrEqual(0.001);
      expect(longest(animation!)).toBeLessThanOrEqual(0.001);
    }
  });

  test("NFR-08@poc FR 7: the same probe keeps its 800 ms without the setting, so the reduction above is the setting's doing", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto(GALLERY);
    await expect(page.locator(".ws-chart").first()).toBeAttached();
    const probe = await page.evaluate(() => {
      const el = document.createElement("div");
      el.style.cssText = "transition: opacity 800ms;";
      document.body.append(el);
      return getComputedStyle(el).transitionDuration;
    });
    expect(longest(probe)).toBeCloseTo(0.8, 5);
  });
});

test.describe("NFR-08@poc dialog and focus", () => {
  test("NFR-08@poc AC2: in an open modal dialog Tab and Shift+Tab never leave it, and the page behind is inert", async ({
    page,
  }) => {
    await page.goto(GALLERY);
    const opener = page.locator('button[data-case="form"]');
    await opener.scrollIntoViewIfNeeded();
    await opener.click();
    const dialog = page.locator("dialog.ws-dialog[open]");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((d) => d.matches(":modal"))).toBe(true);
    const inside = () => page.evaluate(() => document.activeElement?.closest("dialog.ws-dialog") !== null);
    for (let i = 0; i < 14; i += 1) {
      await page.keyboard.press("Tab");
      expect(await inside(), `Tab ${i + 1}`).toBe(true);
    }
    for (let i = 0; i < 14; i += 1) {
      await page.keyboard.press("Shift+Tab");
      expect(await inside(), `Shift+Tab ${i + 1}`).toBe(true);
    }
    // Behind the dialog: no control of the page can take focus.
    const behind = await page.evaluate(() => {
      const outside = [...document.querySelectorAll<HTMLElement>("a[href], button")].filter(
        (el) => !el.closest("dialog.ws-dialog"),
      );
      outside[0]?.focus();
      return { count: outside.length, stolen: document.activeElement === outside[0] };
    });
    expect(behind.count).toBeGreaterThan(3);
    expect(behind.stolen).toBe(false);
  });

  test("NFR-08@poc FR 1: Esc closes the dialog and focus goes back to the button that opened it", async ({
    page,
  }) => {
    await page.goto(GALLERY);
    const opener = page.locator('button[data-case="form"]');
    await opener.scrollIntoViewIfNeeded();
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("dialog.ws-dialog[open]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("dialog.ws-dialog[open]")).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test("NFR-08@poc FR 1: along the Tab order of the gallery every focused element shows a ring of at least 3 px and is not covered by another element", async ({
    page,
  }) => {
    await page.goto(GALLERY);
    await expect(page.locator("main")).toBeVisible();
    const seen = new Set<string>();
    for (let i = 0; i < 45; i += 1) {
      await page.keyboard.press("Tab");
      const state = await page.evaluate(() => {
        const el = document.activeElement as HTMLElement;
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
        const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
        const hit = document.elementFromPoint(x, y);
        return {
          name: `${el.tagName}.${el.className}|${el.textContent?.slice(0, 20) ?? ""}`,
          visible: r.width > 0 && r.height > 0,
          outline: `${s.outlineStyle} ${s.outlineWidth}`,
          width: Number(s.outlineWidth.replace("px", "")),
          style: s.outlineStyle,
          covered: hit !== null && !el.contains(hit) && !hit.contains(el),
          onScreen: r.bottom > 0 && r.top < innerHeight,
        };
      });
      seen.add(state.name);
      if (!state.visible) continue;
      expect(state.style, `${state.name} outline`).not.toBe("none");
      expect(state.width, `${state.name} ring width`).toBeGreaterThanOrEqual(3);
      expect(state.onScreen, `${state.name} on screen`).toBe(true);
      expect(state.covered, `${state.name} covered`).toBe(false);
    }
    expect(seen.size).toBeGreaterThan(15);
  });
});

test.describe("NFR-08@poc edge cases", () => {
  test("NFR-08@poc EC1: every area that scrolls sideways (a narrow window of the gallery) is reached by Tab itself or through a control inside it", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 560, height: 800 });
    await page.goto(GALLERY);
    await expect(page.locator("main")).toBeVisible();
    // Nothing in the gallery overflows by itself: a tab row, the one deliberate sideways scroll, is made too narrow.
    await page
      .locator(".ws-page-tabs")
      .first()
      .evaluate((el: HTMLElement) => el.style.setProperty("max-inline-size", "calc(var(--ws-space-8) * 4)"));
    const marked = await page.evaluate(() => {
      const scrolls = [...document.querySelectorAll<HTMLElement>("main *")].filter((el) => {
        const o = getComputedStyle(el).overflowX;
        return (o === "auto" || o === "scroll") && el.scrollWidth > el.clientWidth + 1;
      });
      scrolls.forEach((el, i) => el.setAttribute("data-nfr08-scroll", String(i)));
      return scrolls.length;
    });
    expect(marked).toBeGreaterThan(0);
    // The rows stand hundreds of stops down the gallery: Tab starts from the control before the first one.
    await page.evaluate(() => {
      const area = document.querySelector("[data-nfr08-scroll]") as HTMLElement;
      const before = [
        ...document.querySelectorAll<HTMLElement>("main :is(a[href], button, input):enabled"),
      ].filter((el) => el.compareDocumentPosition(area) === Node.DOCUMENT_POSITION_FOLLOWING);
      before.at(-1)?.focus();
    });
    const reached = new Set<string>();
    for (let i = 0; i < 400 && reached.size < marked; i += 1) {
      await page.keyboard.press("Tab");
      const id = await page.evaluate(
        () => document.activeElement?.closest("[data-nfr08-scroll]")?.getAttribute("data-nfr08-scroll") ?? "",
      );
      if (id) reached.add(id);
    }
    expect([...reached].sort()).toEqual(Array.from({ length: marked }, (_, i) => String(i)));
  });

  test("NFR-08@poc EC2: focus on a date field shows the frame on the whole field, not only on the typed text", async ({
    page,
  }) => {
    await page.goto(GALLERY);
    const input = page.locator(".ws-date .ws-date-input").first();
    const control = input;
    await control.scrollIntoViewIfNeeded();
    await control.focus();
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    await expect(control).toBeFocused();
    // The ring is drawn by the frame (`:focus-within`) around the typed field, the icon and the chevron.
    const frame = await control.evaluate((input) => {
      const el = input.closest<HTMLElement>(".ws-date-frame")!;
      const s = getComputedStyle(el);
      const box = el.closest(".ws-select-box")!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return {
        style: s.outlineStyle,
        width: Number(s.outlineWidth.replace("px", "")),
        coversField: Math.abs(r.width - box.width) <= 1 && Math.abs(r.height - box.height) <= 8,
      };
    });
    expect(frame.style).not.toBe("none");
    expect(frame.width).toBeGreaterThanOrEqual(3);
    expect(frame.coversField).toBe(true);
  });
});
