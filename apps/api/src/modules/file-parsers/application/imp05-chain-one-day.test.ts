import { describe, expect, it } from "vitest";
import type { StatementOptions } from "../domain/index.ts";
import { expectLinearGrowth } from "../growth.test-helper.ts";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@poc FR 1 (#703 round 1): rows of one day are put in the chain's order in time linear in the day's rows — a
 * file of 20 000 operations of one date (the table limit), printed newest first and with fees, reads in time that grows
 * with them (growth, not seconds), the chain verified. Synthetic amounts.
 */
const HEADER =
  '"Дата i час операції","Деталі операції",MCC,"Сума в валюті картки (UAH)","Сума в валюті операції",Валюта,Курс,"Сума комісій (UAH)","Сума кешбеку (UAH)","Залишок після операції"';
// The table limit counts the header row too.
const ROWS = 19_999;

function oneDay(rows = ROWS): Uint8Array {
  const lines: string[] = [];
  let balance = 1_000_000_00; // in kopiyky
  for (let k = 0; k < rows; k++) {
    const fee = k % 10 === 0 ? 100 : 0;
    const amount = -(100 + (k % 7)) - fee;
    balance += amount;
    const money = (v: number) => (v / 100).toFixed(2);
    lines.push(
      `"16.11.2026 12:00:00","Синтетичний рядок ${k}",5411,${money(amount)},${money(amount + fee)},UAH,—,${fee ? money(fee) : "—"},—,${money(balance)}`,
    );
  }
  return new TextEncoder().encode([HEADER, ...lines.reverse()].join("\n") + "\n");
}

/**
 * #703 money check: the same day as purchase, refund and another operation of one moment, again and again — from x,
 * +50 → x + 50, −50 → x, −30 → x − 30 — printed (oldest first) other, purchase, refund: the printed order dead-ends at
 * every step, and a path through all the rows still exists. Newest first.
 */
function oneDayOfRefunds(rows = ROWS): Uint8Array {
  const lines: string[] = [];
  let balance = 1_000_000_00;
  const money = (v: number) => (v / 100).toFixed(2);
  const row = (k: number, amount: number, after: number) =>
    `"16.11.2026 12:00:00","Синтетичний рядок ${k}",5411,${money(amount)},${money(amount)},UAH,—,—,—,${money(after)}`;
  for (let k = 0; k + 3 <= rows; k += 3) {
    lines.push(row(k, -3000, balance - 3000), row(k + 1, 5000, balance + 5000), row(k + 2, -5000, balance));
    balance -= 3000;
  }
  for (let k = lines.length; k < rows; k++) {
    balance -= 100;
    lines.push(row(k, -100, balance));
  }
  return new TextEncoder().encode([HEADER, ...lines.reverse()].join("\n") + "\n");
}

const UAH: StatementOptions = { account: { currencies: ["UAH"], multiCurrency: false } };

describe("IMP-05@poc FR 1: the chain order of one day is linear", () => {
  it("IMP-05@poc FR 1: 19 999 operations of one date, newest first, with fees — chain verified", () => {
    const [few, bytes] = [oneDay(Math.floor(ROWS / 8)), oneDay()];
    let p!: ReturnType<typeof parseStatement>;
    expectLinearGrowth(
      8,
      () => parseStatement(few, {}, UAH),
      () => (p = parseStatement(bytes, {}, UAH)),
    );
    expect(p.checks.controls.find((c) => c.kind === "balance-chain")!.status).toBe("verified");
    expect(p.events.events.filter((e) => e.feeIncluded === true)).toHaveLength(Math.ceil(ROWS / 10));
  }, 60_000);

  it("IMP-05@poc FR 1: 19 999 operations of one date that dead-end in the printed order — a path is found, chain verified", () => {
    const [few, bytes] = [oneDayOfRefunds(Math.floor(ROWS / 8)), oneDayOfRefunds()];
    let p!: ReturnType<typeof parseStatement>;
    expectLinearGrowth(
      8,
      () => parseStatement(few, {}, UAH),
      () => (p = parseStatement(bytes, {}, UAH)),
    );
    expect(p.events.events).toHaveLength(ROWS);
    expect(p.checks.controls.find((c) => c.kind === "balance-chain")!.status).toBe("verified");
  }, 60_000);
});
