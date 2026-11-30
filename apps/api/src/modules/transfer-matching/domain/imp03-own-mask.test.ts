import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { lineKey, namesOwnAccount, oneSidedToFlag, type SingleTransaction } from "./one-sided.ts";

const CARD = "00000000-0000-4000-8000-000000000002";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000003";
const IBAN = "UA213223130000026007233561234";
// A foreign account whose last 4 characters are the same as the own account's.
const FOREIGN = "DE89370400440532011234";

describe("IMP-03@PoC FR 15 (full number only, owner decision 2026-11-30 item 8 (б)): the last 4 characters never mark", () => {
  const numbers = [
    { accountId: CARD, last4: "9999", full: null },
    { accountId: CURRENT, last4: "1234", full: IBAN },
  ];

  it("IMP-03@PoC FR 15 (full number only): the full IBAN of another own account names it", () => {
    expect(namesOwnAccount(`Zahlungseingang ${IBAN}`, CARD, numbers)).toBe(true);
  });

  it("IMP-03@PoC FR 15 (full number only): a foreign IBAN with the same last 4 characters names nothing", () => {
    expect(namesOwnAccount(`Zahlungseingang ${FOREIGN}`, CARD, numbers)).toBe(false);
  });

  it("IMP-03@PoC FR 15 (full number only): a mask ****1234 or …1234 of the same last 4 names nothing", () => {
    expect(namesOwnAccount("Zahlungseingang ****1234", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("Zahlungseingang …1234", CARD, numbers)).toBe(false);
  });

  it("IMP-03@PoC FR 15 (full number only): the source card's own full number does not mark", () => {
    const own = "DE00000000000000009999";
    const withOwn = [{ accountId: CARD, last4: "9999", full: own }, ...numbers.slice(1)];
    expect(namesOwnAccount(`Zahlungseingang ${own}`, CARD, withOwn)).toBe(false);
  });

  it("IMP-03@PoC FR 15 (full number only): two own accounts sharing the last 4 — only the one whose full number is in the line counts", () => {
    const two = [
      { accountId: CURRENT, last4: "1234", full: IBAN },
      { accountId: SAVINGS, last4: "1234", full: null },
    ];
    expect(namesOwnAccount(`Zahlungseingang ${IBAN}`, CARD, two)).toBe(true);
    expect(namesOwnAccount("Zahlungseingang ****1234", CARD, two)).toBe(false);
  });
});

describe("IMP-03@PoC AC15 (compared at apply time, before the mask): the keys an apply hands over", () => {
  const BATCH = "00000000-0000-4000-8000-0000000000b1";
  const line = (text: string, amount = "600.00"): SingleTransaction => ({
    transactionId: "t1",
    accountId: CARD,
    amount: Money.of(amount, "EUR"),
    date: "2026-10-20",
    importBatchId: BATCH,
    counterparty: null,
    description: text,
  });
  const context = {
    today: "2026-10-20",
    cards: new Set([CARD]),
    proposed: new Set<string>(),
  };

  it("IMP-03@PoC AC15: a line whose key the apply handed over is marked though its stored text is only a mask", () => {
    const stored = line("Zahlungseingang …1234");
    const out = oneSidedToFlag([stored], { ...context, ownSources: new Set([lineKey(stored)]) });
    expect(out[0]?.mark).toBe(true);
    expect(out[0]?.evidence).toEqual(["card-payment", "own-account-number"]);
  });

  it("IMP-03@PoC AC15: the same masked line without an apply-time match (a foreign IBAN with the same last 4) is flagged for review, not marked", () => {
    const stored = line("Zahlungseingang …1234");
    const other = line("Zahlungseingang …1234", "700.00");
    const out = oneSidedToFlag([stored], {
      ...context,
      numbers: [{ accountId: CURRENT, last4: "1234", full: IBAN }],
      ownSources: new Set([lineKey(other)]),
    });
    expect(out).toEqual([{ transactionId: "t1", evidence: ["card-payment"] }]);
  });

  it("IMP-03@PoC AC15: the key reads the amount as a number, the ids in any letter case, and is of one batch only", () => {
    expect(lineKey({ ...line("x", "600"), accountId: CARD.toUpperCase() })).toBe(
      lineKey(line("x", "600.00")),
    );
    expect(lineKey(line("x", "600.00"))).not.toBe(lineKey(line("x", "600.01")));
    expect(lineKey({ ...line("x"), importBatchId: "other" })).not.toBe(lineKey(line("x")));
  });
});
