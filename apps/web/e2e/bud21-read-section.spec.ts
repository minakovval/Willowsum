import { expect, test } from "./fixtures.ts";
import { World } from "./world.ts";
import { xlsx } from "../../api/src/modules/file-storage/synthetic-files.ts";

/**
 * BUD-21@poc FR 4, FR 5, FR 27, FR 31 in a real browser at 1280 px: the block «Як прочитано файл» of S-299 for a bank's
 * history book of 21 columns (XLSX) — the date in separate day, month and year columns and in a column of dates and
 * times (a time only in every fourth row), an operation number, an MCC, a rate, a fee, a balance, the operation's
 * currency, one column empty in every row and a «Тип» column whose expense value is misspelt «Expence». Every card names
 * its column, every role has a name, no role is cut, the parts of the date show «Дата», the empty column says so and
 * «Expence» is read as an expense. The real API, worker and PostgreSQL; the book is synthetic.
 */
const ROWS = 1200;
const LONG = "Сума у валюті картки з урахуванням усіх комісій банку-емітента та кешбеку";
const WORD = "Нотатка_без_пробілів_дуже_довгий_ідентифікатор_колонки_банку";
const HEADERS = [
  "Номер операції",
  "День",
  "Місяць",
  "Рік",
  "Дата і час операції",
  WORD,
  "Опис операції",
  "Тип",
  "Категорія",
  "Деталі",
  "Сума",
  "Мерчант",
  "MCC",
  "Сума у валюті операції",
  "Курс",
  LONG,
  "Комісія (грн)",
  "Кешбек (грн)",
  "Залишок після операції",
  "Валюта операції",
  "Коментар",
];

function bankBook(): Buffer {
  const rows: string[][] = [HEADERS];
  for (let i = 0; i < ROWS; i++) {
    const d = new Date(Date.UTC(2025, 0, 1) + i * 86_400_000);
    const two = (n: number) => String(n).padStart(2, "0");
    const dmy = `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
    const kind = i % 10 === 0 ? "Income" : i % 10 === 1 ? "Transfer" : "Expence";
    const amount = kind === "Income" ? `${900 + (i % 5)}.00` : `-${40 + (i % 30)}.50`;
    rows.push([
      `op-${100000 + i}`,
      String(d.getUTCDate()),
      String(d.getUTCMonth() + 1),
      String(d.getUTCFullYear()),
      i % 4 === 3 ? "12:30:00" : `${dmy} 12:30:00`,
      i % 3 === 0 ? "—" : "Синтетична примітка",
      `Синтетична крамниця ${i % 9}`,
      kind,
      ["Продукти", "Кафе", "Транспорт"][i % 3]!,
      i % 4 === 0 ? "Деталі платежу" : "—",
      amount,
      `Вигаданий мерчант ${i % 7}`,
      i % 2 === 0 ? "5411" : "—",
      i % 5 === 0 ? `-${3 + (i % 4)}.10` : "—",
      i % 5 === 0 ? "41.2000" : "—",
      amount,
      i % 50 === 0 ? "5.00" : "—",
      i % 20 === 0 ? "1.20" : "—",
      `${10000 + i}.00`,
      i % 5 === 0 ? "EUR" : "UAH",
      "",
    ]);
  }
  return xlsx({ rows });
}

test("BUD-21@poc FR 4, FR 5, FR 27, FR 31 e2e: «Як прочитано файл» of a 21-column bank book names every column and role, the date's parts show «Дата», nothing is cut at 1280 px", async ({
  browser,
}) => {
  test.setTimeout(90_000);
  const world = await World.create(browser);
  try {
    const { page } = world;
    await page.goto("/#/money/transactions/rules/suggestions");
    await page.getByRole("button", { name: "Завантажити файл історії" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Завантажити файл історії" });
    await dialog.locator('input[type="file"]').setInputFiles({
      name: "istoriya-banku.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: bankBook(),
    });
    const read = page.getByRole("region", { name: "Як прочитано файл" });
    await expect(read).toBeVisible({ timeout: 40_000 });
    const cards = read.locator(".hist-column");
    await expect(cards).toHaveCount(HEADERS.length);

    const m = await read.evaluate((region) =>
      [...region.querySelectorAll(".hist-column")].map((c) => {
        const label = c.querySelector(".ws-select-label")!;
        const value = c.querySelector(".ws-select-value")!;
        return {
          name: label.textContent,
          labelWidth: label.getBoundingClientRect().width,
          role: value.textContent,
          cut: value.scrollWidth > value.clientWidth,
          evidence: c.querySelector(".hist-evidence")?.textContent ?? null,
          cardRight: c.getBoundingClientRect().right,
          regionRight: region.getBoundingClientRect().right,
        };
      }),
    );
    await read.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/bud21-read-section-1280.png" });
    expect(m.map((c) => c.name)).toEqual(HEADERS);
    for (const c of m) {
      expect(c.labelWidth, c.name ?? "").toBeGreaterThan(8);
      expect(c.cut, `${c.name}: ${c.role}`).toBe(false);
      expect(c.cardRight).toBeLessThanOrEqual(c.regionRight);
      expect(c.evidence ?? "").not.toMatch(/Не використовувати|(^|\D)0 з 0(\D|$)/);
    }
    const by = (name: string) => m.find((c) => c.name === name)!;
    for (const [name, part] of [
      ["День", "день"],
      ["Місяць", "місяць"],
      ["Рік", "рік"],
    ] as const) {
      expect(by(name).role).toBe("Дата");
      expect(by(name).evidence).toBe(`Частина дати: ${part}`);
    }
    expect(by("Коментар").evidence).toBe("Порожня колонка");
    expect(by("MCC").role).toBe("MCC");
    expect(by("Курс").role).toBe("Курс");
    expect(by("Залишок після операції").role).toBe("Залишок");
    await expect(read).not.toContainText("Інша роль");
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
    ).toBe(0);

    const expence = page.getByRole("combobox", { name: /«Expence»/ });
    await expect(expence).toHaveValue("expense");
  } finally {
    await world.close();
  }
});
