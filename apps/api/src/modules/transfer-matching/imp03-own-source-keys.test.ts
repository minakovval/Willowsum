import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { createCardPaymentTransfers, type CardPaymentDeps } from "./index.ts";
import { lineKey } from "./domain/index.ts";

const CARD = "00000000-0000-4000-8000-000000000002";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const IBAN = "UA213223130000026007233561234";
const FOREIGN = "DE89370400440532011234";

const transfers = (enabled = true) =>
  createCardPaymentTransfers({
    enabled: async () => enabled,
    cards: async (_h: string, ids: readonly string[]) => new Set(ids.filter((id) => id === CARD)),
    oneSided: {
      ownNumbers: async () => [
        { accountId: CURRENT, last4: "1234", full: IBAN },
        { accountId: CARD, last4: "9999", full: null },
      ],
    },
  } as unknown as CardPaymentDeps);

const line = (
  rawText: string,
  over: Partial<Parameters<ReturnType<typeof transfers>["ownSourceKeys"]>[2][number]> = {},
) => ({
  rawText,
  accountId: CARD,
  date: "2026-10-20",
  amount: Money.of("600.00", "EUR"),
  ...over,
});

describe("IMP-03@PoC AC15 (compared at apply time): the full IBAN in the original text is what counts", () => {
  it("IMP-03@PoC AC15: the original text with the own IBAN in full gives the key of the line as the books keep it (masked)", async () => {
    const l = line(`Zahlungseingang ${IBAN}`);
    expect(await transfers().ownSourceKeys("h", BATCH, [l])).toEqual([
      lineKey({ importBatchId: BATCH, ...l }),
    ]);
  });

  it("IMP-03@PoC FR 15: a foreign IBAN with the same last 4 characters gives no key — the line is not marked", async () => {
    expect(await transfers().ownSourceKeys("h", BATCH, [line(`Zahlungseingang ${FOREIGN}`)])).toEqual([]);
    expect(await transfers().ownSourceKeys("h", BATCH, [line("Zahlungseingang ****1234")])).toEqual([]);
  });

  it("IMP-03@PoC FR 15: two lines alike in card, date and amount, only one naming the own IBAN — no key (they cannot be told apart in the books)", async () => {
    const own = line(`Zahlungseingang ${IBAN}`);
    const foreign = line(`Zahlungseingang ${FOREIGN}`);
    expect(await transfers().ownSourceKeys("h", BATCH, [own, foreign])).toEqual([]);
    expect(await transfers().ownSourceKeys("h", BATCH, [own, own])).toHaveLength(1);
  });

  it("IMP-03@PoC FR 15: no key for an outgoing line, a line of an account that is no card, or with transfers off", async () => {
    const text = `Zahlungseingang ${IBAN}`;
    expect(
      await transfers().ownSourceKeys("h", BATCH, [line(text, { amount: Money.of("-600.00", "EUR") })]),
    ).toEqual([]);
    expect(await transfers().ownSourceKeys("h", BATCH, [line(text, { accountId: CURRENT })])).toEqual([]);
    expect(await transfers(false).ownSourceKeys("h", BATCH, [line(text)])).toEqual([]);
  });
});
