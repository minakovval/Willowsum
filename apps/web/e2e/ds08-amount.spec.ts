import type { Page } from "@playwright/test";
import { answerSession, expect, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * DS-08@ds AC9 in a real browser, design v2: the main amount of «Рахунки» in a wide card (1280 px) and in a narrow one
 * (390 px, where the desktop side panel leaves the card under 16rem). Synthetic data, answered in the browser.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
const none = { total: eur("0.00"), approximate: false, unavailableCount: 0 };
const json = (body: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const account = (total: string) => ({
  id: "b0000000-0000-4000-8000-000000000001",
  name: "Поточний",
  kind: "current",
  group: "cash",
  institution: null,
  number: null,
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-01",
  favourite: false,
  inProfileCurrency: { total: eur(total), approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
  loan: null,
});

async function answer(page: Page, total: string) {
  await page.route("**/v1/space", (route) =>
    route.fulfill(json({ name: "Дім", dataRegion: "eu", reportingCurrency: "EUR", timeZone: "Europe/Kyiv" })),
  );
  // One account: without any, the page shows its empty state instead of the sums.
  await page.route("**/v1/accounts?**", (route) =>
    route.fulfill(json({ items: [account(total)], nextCursor: null })),
  );
  await page.route("**/v1/accounts/summary**", (route) =>
    route.fulfill(
      json({
        currency: "EUR",
        cash: { ...none, total: eur(total) },
        moneyTogether: {
          total: eur(total),
          approximate: false,
          unavailableCount: 0,
          staleRateCount: 0,
          rate: null,
          breakdown: [],
        },
        credit: { cardDebt: none, loanDebt: { ...none, total: null } },
        sources: { import: 0, manual: 1 },
        netWorth: none,
        hidden: { cash: 0, credit: 0 },
      }),
    ),
  );
}

async function measure(page: Page, width: number, total: string, narrow: boolean) {
  await page.setViewportSize({ width, height: 900 });
  await answer(page, total);
  await page.goto("/?design=v2#/money/accounts");
  await page.reload();
  const amount = page.locator(".accounts-total .ws-amount-fit");
  await expect(amount).toBeVisible();
  // The narrow card of the criterion (not wider than 16rem): the page's own card is wider at both widths.
  if (narrow)
    await page.addStyleTag({ content: ".ws-card:has(.accounts-total) { max-inline-size: 16rem; }" });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  return page.evaluate(async () => {
    // Two frames: the fit is measured in a layout effect and by a ResizeObserver.
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const box = document.querySelector<HTMLElement>(".accounts-total")!;
    const card = box.closest<HTMLElement>(".ws-card")!;
    const fit = box.querySelector<HTMLElement>(".ws-amount-fit")!;
    const shown = fit.querySelector<HTMLElement>(".ws-amount:not(.ws-amount-fit__probe)")!;
    const sign = shown.querySelector<HTMLElement>(".ws-amount-currency")!;
    const read = box.cloneNode(true) as HTMLElement;
    read.querySelectorAll('[aria-hidden="true"]').forEach((el) => el.remove());
    const style = getComputedStyle(card);
    return {
      base: getComputedStyle(fit).fontSize,
      weight: getComputedStyle(shown).fontWeight,
      signRatio:
        Number(getComputedStyle(sign).fontSize.replace("px", "")) /
        Number(getComputedStyle(shown).fontSize.replace("px", "")),
      face: document.fonts.check(`300 ${getComputedStyle(fit).fontSize} "Onest"`, "0123456789"),
      cardWidth: card.getBoundingClientRect().width,
      pageWidth: document.documentElement.scrollWidth,
      // How far the drawn amount sticks out of the card's content box.
      outside:
        shown.getBoundingClientRect().right -
        (card.getBoundingClientRect().right - Number(style.paddingRight.replace("px", ""))),
      cut: box.scrollWidth - box.clientWidth,
      reader: read.textContent!.replace(/\s/g, " ").trim(),
    };
  });
}

// The wide card draws `amount-xl`; the narrow one starts the ladder at `amount-l`.
for (const [width, card, role] of [
  [1280, "wide", "amount-xl"],
  [1280, "narrow", "amount-l"],
  [390, "wide", "amount-xl"],
  [390, "narrow", "amount-l"],
] as const)
  test(`DS-08@ds AC9: the main amount of the ${card} card at ${width} px is weight 300 from ${role}, inside the card, and read in full`, async ({
    page,
  }) => {
    const small = await measure(page, width, "1.00", card === "narrow");
    await page.unrouteAll();
    await answerSession(page);
    const long = await measure(page, width, "412380.55", card === "narrow");
    const size = await page.evaluate((name) => {
      const probe = document.body.appendChild(document.createElement("span"));
      probe.style.fontSize = `var(--ws-text-${name}-size)`;
      const resolved = getComputedStyle(probe).fontSize;
      probe.remove();
      return resolved;
    }, role);
    const sixteenRem = await page.evaluate(
      () => 16 * Number(getComputedStyle(document.documentElement).fontSize.replace("px", "")),
    );
    expect(long.cardWidth <= sixteenRem).toBe(card === "narrow");
    expect(long.base).toBe(size);
    expect(long.weight).toBe("300");
    expect(long.signRatio).toBeCloseTo(0.55, 2);
    expect(long.face).toBe(true);
    expect(long.outside).toBeLessThanOrEqual(0.5);
    expect(long.cut).toBeLessThanOrEqual(0);
    expect(long.cardWidth).toBe(small.cardWidth);
    expect(long.pageWidth).toBe(small.pageWidth);
    expect(long.reader).toBe("412 380,55 €");
  });

/** A width of the gallery's demo box (a fixture, not a design value), see below. */
const BOX_WIDTH = 314;

/** What every fitted amount of the gallery shows and at which size, once the fonts are in. */
async function fitted(page: Page, delayMs: number) {
  await page.route(/\.woff2?$/, async (route) => {
    await new Promise((done) => setTimeout(done, delayMs));
    await route.continue();
  });
  // A box between the two widths of the longest sum: it fits the loaded font at full size, not a wider fallback.
  // CSSOM, not a <style>: the page's CSP refuses an injected style sheet.
  await page.addInitScript((boxWidth) => {
    new MutationObserver(() => {
      const box = document.querySelector<HTMLElement>(".gallery-fit__case:first-child .gallery-fit__box");
      const size = `${boxWidth}px`;
      if (box && box.style.inlineSize !== size) box.style.inlineSize = size;
    }).observe(document, { childList: true, subtree: true });
  }, BOX_WIDTH);
  await page.goto("/?design=v1#/gallery/tokens");
  await expect(page.locator("#g-fit")).toBeAttached();
  await page.waitForFunction(() => document.fonts.status === "loaded");
  return page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    return [...document.querySelectorAll(".gallery-fit__box .ws-amount-fit")].map((fit) => {
      const shown = fit.querySelector<HTMLElement>(".ws-amount:not(.ws-amount-fit__probe)")!;
      return `${shown.textContent} @ ${shown.style.fontSize}`;
    });
  });
}

test("DS-05@poc FR 3: an amount measured before its web font arrived is fitted again when it does", async ({
  page,
  context,
}) => {
  const slow = await fitted(page, 2000);
  const fast = await fitted(await context.newPage(), 0);
  expect(slow.length).toBeGreaterThan(0);
  expect(slow).toEqual(fast);
});

test("DS-05@poc FR 3: with reduced motion a fitted amount is measured at once and stays as it is", async ({
  page,
}) => {
  const drawn = () =>
    page.evaluate(async () => {
      await document.fonts.ready;
      const snap = () =>
        [...document.querySelectorAll(".gallery-fit__box .ws-amount-fit")].map((fit) => {
          const shown = fit.querySelector<HTMLElement>(".ws-amount:not(.ws-amount-fit__probe)")!;
          return `${shown.textContent} @ ${shown.style.fontSize}`;
        });
      const seen = new Set<string>();
      for (let frame = 0; frame < 30; frame++) {
        await new Promise((done) => requestAnimationFrame(done));
        seen.add(snap().join(" | "));
      }
      return [...seen];
    });
  await page.goto("/?design=v2#/gallery/tokens");
  await expect(page.locator("#g-fit")).toBeAttached();
  const usual = await drawn();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(page.locator("#g-fit")).toBeAttached();
  expect(await drawn()).toEqual(usual);
});
