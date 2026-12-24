import { describe, expect, it } from "vitest";
import { parseStatement } from "./parse-statement.ts";

/**
 * IMP-05@PoC AC 9: a card's charge that is empty in every row is asked about, never read as the purchase in the
 * purchase's currency. Every name, amount and date is invented.
 */
const CHARGES = ["Billing amount", "Card amount", "Сума в валюті картки", "Kwota na rachunku"];
const LAYOUTS = [
  {
    header: (c: string) => `Original amount,Original currency,${c},Currency`,
    row: "-8.34,CAD,,USD",
    own: "USD",
  },
  {
    header: (c: string) => `${c},Currency,Original amount,Original currency`,
    row: ",USD,-8.34,CAD",
    own: "USD",
  },
  {
    header: (c: string) => `Original amount,Currency,${c},Account currency`,
    row: "-8.34,CAD,,USD",
    own: "USD",
  },
  { header: (c: string) => `Original amount,Original currency,${c}`, row: "-8.34,CAD,", own: null },
] as const;
const ACCOUNTS = [
  { name: "none yet", account: undefined },
  { name: "USD", account: { currencies: ["USD"], multiCurrency: false } },
  { name: "CAD", account: { currencies: ["CAD"], multiCurrency: false } },
  { name: "USD and CAD", account: { currencies: ["USD", "CAD"], multiCurrency: true } },
] as const;

describe("IMP-05@PoC AC 9: a card's charge empty in all 20 rows", () => {
  for (const charge of CHARGES)
    for (const { header, row, own } of LAYOUTS)
      it.each(ACCOUNTS)(`IMP-05@PoC AC 9: «${header(charge)}», account $name: no row has a sum`, (a) => {
        const lines = Array.from(
          { length: 20 },
          (_, i) => `2026-10-${String(i + 1).padStart(2, "0")},Shop,${row}`,
        );
        const bytes = new TextEncoder().encode(
          [`Date,Description,${header(charge)}`, ...lines].join("\n") + "\n",
        );
        const { events } = parseStatement(bytes, {}, a.account ? { account: a.account } : {});
        expect(events.events).toHaveLength(20);
        for (const e of events.events) {
          expect(e.legs).toEqual([]);
          expect(e.flags).toContain("amount-unreadable");
          expect([e.amountFromOperation ?? false, e.currencyOfOperation ?? false]).toEqual([false, false]);
          expect(e.original).toEqual({ amount: "-8.34", currency: "CAD" });
          if (own !== null) expect(e.currency).toBe(own);
        }
      });
});
