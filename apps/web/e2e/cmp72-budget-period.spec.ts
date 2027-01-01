import { answerSession, answerSpace, expect, h1, test } from "./fixtures.ts";

test.beforeEach(({ page }) => answerSession(page));

/**
 * CMP-72@poc AC9 in a real browser at 1280 px: the period control of «Бюджет» — arrows 36 × 36 px, the period button
 * 36 px high with a 1 px border, the hit area of each of the three at least 44 × 44 px. The screenshot goes to `WS_SHOT`.
 */
test.use({ viewport: { width: 1280, height: 800 } });

test("CMP-72@poc AC9: on «Бюджет» the arrows are 36 × 36 px, the period button 36 px high with a 1 px 7B8494 border, every hit area 44 × 44 px or more", async ({
  page,
}) => {
  await answerSpace(page);
  await page.goto("/#/planning/budget");
  await expect(h1(page)).toHaveText("Бюджет");
  const group = page.getByRole("group", { name: "Бюджетний період" });
  await expect(group).toBeVisible();
  await expect(page.getByRole("button", { name: "Тип періоду" })).toHaveCount(0);

  const measure = (name: string | RegExp) =>
    group.getByRole("button", { name }).evaluate((el) => {
      const box = el.getBoundingClientRect();
      const after = getComputedStyle(el, "::after");
      const style = getComputedStyle(el);
      return {
        width: box.width,
        height: box.height,
        hitWidth: Math.max(box.width, Number(after.width.replace("px", "")) || 0),
        hitHeight: Math.max(box.height, Number(after.height.replace("px", "")) || 0),
        border: style.borderTopWidth,
        // The border is the token `border-control` (7B8494): the colour a probe takes from the same token.
        borderIsToken: (() => {
          const probe = document.createElement("span");
          probe.style.color = "var(--ws-border-control)";
          document.body.append(probe);
          const token = getComputedStyle(probe).color;
          probe.remove();
          return style.borderTopColor === token;
        })(),
      };
    });
  const prev = await measure("Попередній місяць");
  const next = await measure("Наступний місяць");
  const current = await measure(/^[А-Яа-яІіЇїЄє]+ \d{4}$/);
  for (const arrow of [prev, next]) {
    expect([arrow.width, arrow.height]).toEqual([36, 36]);
    expect(arrow.border).toBe("0px");
  }
  expect(current.height).toBe(36);
  expect(current.border).toBe("1px");
  expect(current.borderIsToken).toBe(true);
  for (const control of [prev, next, current]) {
    expect(control.hitWidth).toBeGreaterThanOrEqual(44);
    expect(control.hitHeight).toBeGreaterThanOrEqual(44);
  }
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);

  await group.getByRole("button", { name: /^[А-Яа-яІіЇїЄє]+ \d{4}$/ }).click();
  await expect(page.getByRole("listbox", { name: "Періоди бюджету" })).toBeVisible();
  await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/cmp72-budget-period-1280.png" });
});
