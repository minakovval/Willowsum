import { expect } from "@playwright/test";
import { apply, family, upload } from "./acc-poc-support.ts";
import { test } from "./fixtures.ts";
import { World } from "./world.ts";
import type { Family } from "./acc-poc-support.ts";

/**
 * Acceptance scenarios 9 and 8 (the import steps) of the release card `poc` (wave 4, row 3): the statements of the four
 * banks of the synthetic family (monobank, Revolut, BBVA as XLSX, Raiffeisen Україна as CSV in cp1251) are imported file
 * by file, and the balance of each of the seven accounts is the closing balance of the generator's `truth.json`; the
 * same file again creates nothing. Real statements are not read by an agent (the release card, scenario 9: the owner
 * does it). Chromium at 1280 px, the real API and worker; synthetic files only.
 */
test.use({ viewport: { width: 1280, height: 800 } });

interface Plan {
  readonly id: string;
  readonly name: string;
  readonly bank: string;
  readonly country: string;
  readonly kind: "current" | "credit-card" | "loan";
  readonly currency: string;
  readonly file: string;
  /** The last four digits of the card or IBAN the generator prints; the loan has none. */
}

/** The wizard\'s picker adds the kind to the name of a card or a loan. */
const PICKER: Record<string, string | undefined> = { "credit-card": "кредитна картка", loan: "кредит" };

const PLAN: readonly Plan[] = [
  {
    id: "mono-black",
    name: "monobank Black",
    bank: "monobank",
    country: "UA",
    kind: "current",
    currency: "UAH",
    file: "monobank/mono-black-2024.csv",
  },
  {
    id: "mono-credit",
    name: "monobank Кредитка",
    bank: "monobank",
    country: "UA",
    kind: "credit-card",
    currency: "UAH",
    file: "monobank/mono-credit-2024.csv",
  },
  {
    id: "raif-uah",
    name: "Raiffeisen UAH",
    bank: "Raiffeisen Bank Україна",
    country: "UA",
    kind: "current",
    currency: "UAH",
    file: "raiffeisen-ua/raif-uah-2024.csv",
  },
  {
    id: "bbva-eur",
    name: "BBVA EUR",
    bank: "BBVA",
    country: "ES",
    kind: "current",
    currency: "EUR",
    file: "bbva/bbva-eur-2024.xlsx",
  },
  {
    id: "bbva-loan",
    name: "BBVA Позика",
    bank: "BBVA",
    country: "ES",
    kind: "loan",
    currency: "EUR",
    file: "bbva/bbva-loan-2024.xlsx",
  },
  {
    id: "revolut-usd",
    name: "Revolut USD",
    bank: "Revolut",
    country: "LT",
    kind: "current",
    currency: "USD",
    file: "revolut/revolut-usd-2024.csv",
  },
];

/** `4148.6` and `4148.60` are one amount; the statements print two decimals, the ledger drops a trailing zero. */
const cents = (amount: string): string => {
  const [whole = "", fraction = ""] = amount.split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
};

async function addAccount(world: World, data: Family, p: Plan): Promise<void> {
  await world.account({
    kind: p.kind,
    name: p.name,
    institution: { name: p.bank, country: p.country },
    // A card or a loan is entered with the debt as a positive number; the statement prints it negative.
    balance: { amount: data.entry(p.file).openingBalance.replace("-", ""), currency: p.currency },
    balanceDate: "2023-12-31",
    ...(p.kind === "current"
      ? {}
      : { annualRate: "10", ...(p.kind === "loan" ? { monthlyPayment: "300.00" } : {}) }),
  });
}

const label = (p: Plan): string => (PICKER[p.kind] ? `${p.name} · ${PICKER[p.kind]}` : p.name);

async function balances(world: World): Promise<Record<string, string>> {
  const list = await world.api<{ items: { name: string; currencies: { amount: { amount: string } }[] }[] }>(
    "GET",
    "/v1/accounts",
  );
  return Object.fromEntries(list.items.map((a) => [a.name, cents(a.currencies[0]!.amount.amount)]));
}

// Known defect #1125 (the walkthrough report of wave 4, row 3): the two Revolut rows of state REVERTED are imported as
// expenses, so the balance is 58,00 € below the statement's. The generator's `truth.json` says these rows are skipped.
test("ACC-POC-09: the Revolut EUR statement — the reverted rows are not imported, the balance is the statement's", async ({
  browser,
}) => {
  test.setTimeout(210_000);
  const data = family();
  const world = await World.create(browser);
  try {
    const revolut: Plan = {
      id: "revolut-eur",
      name: "Revolut EUR",
      bank: "Revolut",
      country: "LT",
      kind: "current",
      currency: "EUR",
      file: "revolut/revolut-eur-2024.csv",
    };
    await addAccount(world, data, revolut);
    await upload(world.page, "revolut-eur-2024.csv", data.read(revolut.file), label(revolut));
    await apply(world.page);
    // TEMPORARY (owner decision 2026-12-05, option а; docs/decisions/log/2026-12-05-e2e-119-poll.md): the worker's
    // hand-off of the imported rows to the balance is slow in CI (known backlog #1158). Basis, from the e2e jobs of
    // 2026-12-05: whole test 43.2–56.1 s when it passes (jobs 145493353934, 145502154527, 145500690073,
    // 145499534677); with 60 s here it failed 4 times (jobs 145504647857, 145516604759, 145516610180, 145516616098)
    // after 1.1–1.3 m with 1585.34 of 1808.87, so the hand-off there is longer than 60 s and not measured to its end.
    // 120 s = 1.5 × the 78 s of the longest of those runs (1.3 m), 2 × the 60 s it is known to exceed, and above the
    // 96 s (1.6 m) whole test of a green local full run with this change. The real fix
    // is issue #1191 (a faster worker queue); after it this poll goes back to 60_000 and `setTimeout` to 150_000.
    await expect
      .poll(async () => (await balances(world))["Revolut EUR"], { timeout: 120_000 })
      .toBe(data.entry(revolut.file).closingBalance);
    expect((await world.api<{ count: number }>("GET", "/v1/transactions")).count).toBe(
      data.transactions(revolut.file),
    );
  } finally {
    await world.close();
    data.remove();
  }
});

// FIN-01@PoC FR 19 (defect #1126, S3): after the loan statement is imported, the loan is shown as a debt with a minus, as
// a card is, and «Кредитні» shows «Кредити: −<сума>» with one minus.
test("ACC-POC-09: «Рахунки» after the BBVA loan statement — «Кредити: −<сума>» with one minus (FIN-01@PoC FR 19, defect 1126)", async ({
  browser,
}) => {
  test.setTimeout(150_000);
  const data = family();
  const world = await World.create(browser);
  try {
    const loan = PLAN.find((p) => p.kind === "loan")!;
    await addAccount(world, data, loan);
    await upload(world.page, loan.file.split("/").pop()!, data.read(loan.file), label(loan));
    await apply(world.page);
    // The journal catches up some seconds after the import: wait until the balance has left the opening debt and
    // stopped moving (the statement's closing step is the last to write), then look at the page.
    let seen = "";
    await expect
      .poll(
        async () => {
          const now = (await balances(world))[loan.name] ?? "";
          const settled =
            now === seen && now !== `-${cents(data.entry(loan.file).openingBalance.replace("-", ""))}`;
          seen = now;
          return settled;
        },
        { timeout: 60_000, intervals: [4_000] },
      )
      .toBe(true);
    // A loan is a debt with a minus, as a card is; the bank's «INTERESES PRÉSTAMO» rows replace the calculated interest
    // of their months (FIN-01@PoC FR 26, #1215), so the debt is the statement's closing balance.
    expect(Number(seen)).toBeLessThan(0);
    expect(seen).toBe(data.entry(loan.file).closingBalance);
    await world.page.goto("/#/money/accounts");
    const credit = world.page.getByRole("region", { name: "Кредитні" });
    await expect(credit.getByText(/^Кредити: −\d/)).toBeVisible();
    await expect(credit.getByText(/−−/)).toHaveCount(0);
  } finally {
    await world.close();
    data.remove();
  }
});

// Keep this test last in the file: its import leaves ~1 400 journal hand-offs queued on the worker shared by the whole
// run (defect #1158), and a test that follows waits for its own balance behind them (CI run 47441129380: the Revolut EUR
// balance was 1585,34 of 1808,87 after 60 s).
// Known defect #1158 (the walkthrough of wave 4, row 3): the balances on «Рахунки» lag behind the imported rows.
// ARC-04 round robin (the modules take turns for free slots) fixed the 2-bank test at :119, but this 3-bank test still
// exceeds the balance poll in CI (job 145488654549: the poll timed out after 240 s with stale balances, BBVA EUR
// 5771,05 of 4148,60). When it is fixed, this test passes and `test.fail` turns it red: remove the marker.
test("ACC-POC-09: the 2024 statements of monobank, BBVA and Raiffeisen give each account the statement's closing balance and the transfers between own accounts as pairs; a file again creates nothing", async ({
  browser,
}) => {
  test.skip(
    true,
    "turned off until issue 1158 is fixed (owner decision 2026-12-05, docs/decisions/log/2026-12-05-owner-skip-acc-poc-09-206.md)",
  );
  test.setTimeout(420_000);
  const data = family();
  const world = await World.create(browser);
  try {
    const { page } = world;
    for (const p of PLAN) await addAccount(world, data, p);
    for (const p of PLAN) {
      await upload(page, p.file.split("/").pop()!, data.read(p.file), label(p));
      await apply(page);
    }
    // The balance follows the ledger some seconds after the last batch (the cache is refreshed in the background).
    // The expected numbers are the statements': a loan and a card are shown as the debt, with the minus (#1126).
    await expect
      .poll(async () => await balances(world), { timeout: 240_000 })
      .toEqual(Object.fromEntries(PLAN.map((p) => [p.name, data.entry(p.file).closingBalance])));
    const imported = (await world.api<{ count: number }>("GET", "/v1/transactions")).count;
    expect(imported).toBe(PLAN.reduce((n, p) => n + data.transactions(p.file), 0));
    await page.screenshot({ path: process.env["WS_SHOT"] ?? "test-results/acc-poc-09-accounts-1280.png" });

    await page.goto("/#/money/transactions/pairs");
    // Pairs of the 2024 transfers between accounts of these files: 12 BBVA→loan and 12 Raiffeisen→monobank are proposed
    // (monobank→card repayments are not: see the PR note on accounts without a number).
    await expect(page.getByRole("tab", { name: /^Пари · 24/ }).or(page.getByText(/Пари · 24/))).toBeVisible({
      timeout: 60_000,
    });

    // The same file again: every row is a duplicate and nothing is created.
    const again = PLAN[0]!;
    await upload(page, again.file.split("/").pop()!, data.read(again.file), label(again));
    await expect(page.getByText(`Вже імпортовано: ${data.transactions(again.file)}`)).toBeVisible();
    await apply(page);
    expect((await world.api<{ count: number }>("GET", "/v1/transactions")).count).toBe(imported);
  } finally {
    await world.close();
    data.remove();
  }
});
