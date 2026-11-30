import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { createCardPaymentTransfers, type CardPaymentDeps } from "./index.ts";

const CARD = "00000000-0000-4000-8000-000000000002";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000003";
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const IBAN = "UA213223130000026007233561234";
const CARD_OWN = "DE00000000000000009999";

const transfers = () =>
  createCardPaymentTransfers({
    enabled: async () => true,
    cards: async (_h: string, ids: readonly string[]) => new Set(ids.filter((id) => id === CARD)),
    oneSided: {
      ownNumbers: async () => [
        { accountId: CURRENT, last4: "1234", full: IBAN },
        { accountId: CARD, last4: "9999", full: CARD_OWN },
      ],
    },
  } as unknown as CardPaymentDeps);

const line = (rawText: string, accountId = CARD) => ({
  rawText,
  accountId,
  date: "2026-10-20",
  amount: Money.of("600.00", "EUR"),
});

describe("SEC-830: ownSourceKeys gives keys only for card lines naming ANOTHER own account in full", () => {
  it("IMP-03@PoC FR 15: a card line naming the card's own full number gives no key", async () => {
    expect(await transfers().ownSourceKeys("h", BATCH, [line(`Zahlungseingang ${CARD_OWN}`)])).toEqual([]);
  });

  it("IMP-03@PoC FR 15: a line of an account that is no card gives no key, though it names another own IBAN", async () => {
    expect(await transfers().ownSourceKeys("h", BATCH, [line(`Zahlungseingang ${IBAN}`, SAVINGS)])).toEqual(
      [],
    );
  });
});
