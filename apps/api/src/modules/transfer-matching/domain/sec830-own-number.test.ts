import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { lineKey, namesOwnAccount, oneSidedToFlag, type SingleTransaction } from "./one-sided.ts";

const CARD = "00000000-0000-4000-8000-000000000002";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const IBAN = "UA213223130000026007233561234";
const numbers = [
  { accountId: CARD, last4: "9999", full: null },
  { accountId: CURRENT, last4: "1234", full: IBAN },
];

describe("SEC-830: the full-number matcher of IMP-03@PoC FR 15", () => {
  it("IMP-03@PoC FR 15: spaces, hyphens and lower case of the own IBAN still name it", () => {
    expect(namesOwnAccount("payment ua21 3223 1300 0002 6007 2335 6123 4", CARD, numbers)).toBe(true);
    expect(namesOwnAccount("payment UA21-3223-1300-0002-6007-2335-6123-4", CARD, numbers)).toBe(true);
  });

  it("IMP-03@PoC FR 15: the own IBAN cut short by one character, or its masked form, names nothing", () => {
    expect(namesOwnAccount(`payment ${IBAN.slice(0, -1)}`, CARD, numbers)).toBe(false);
    expect(namesOwnAccount(`payment ${IBAN.slice(1)}`, CARD, numbers)).toBe(false);
    expect(namesOwnAccount("payment UA…1234", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("payment ••1234", CARD, numbers)).toBe(false);
  });

  it("IMP-03@PoC FR 15: an own full number shorter than 15 characters never names the account", () => {
    const short = [{ accountId: CURRENT, last4: "5678", full: "12345678905678" }];
    expect(namesOwnAccount("payment 12345678905678", CARD, short)).toBe(false);
  });

  it("IMP-03@PoC FR 15: an own account number found only inside a longer foreign number names nothing", () => {
    // An own number kept without its bank code (ACCOUNT_RE) is part of a foreign IBAN of another bank.
    const plain = [{ accountId: CURRENT, last4: "1234", full: "0000026007233561234" }];
    expect(namesOwnAccount("payment UA213052990000026007233561234", CARD, plain)).toBe(false);
    expect(namesOwnAccount("payment 9900000260072335612345", CARD, plain)).toBe(false);
    // ...while the same number standing alone, or in the own IBAN with spaces, still names it.
    expect(namesOwnAccount("payment 0000026007233561234", CARD, plain)).toBe(true);
  });

  it("IMP-03@PoC FR 15: the own IBAN glued to a label, or followed by a spaced reference, still names it", () => {
    expect(namesOwnAccount(`IBAN${IBAN} payment`, CARD, numbers)).toBe(true);
    expect(namesOwnAccount(`payment ${IBAN} 5678`, CARD, numbers)).toBe(true);
  });
});

describe("SEC-830: the books' masked text never marks; only this batch's keys do", () => {
  const BATCH = "00000000-0000-4000-8000-0000000000b1";
  const OTHER = "00000000-0000-4000-8000-0000000000b2";
  const t = (description: string, importBatchId: string | null = BATCH): SingleTransaction => ({
    transactionId: "t1",
    accountId: CARD,
    amount: Money.of("600.00", "EUR"),
    date: "2026-10-20",
    importBatchId,
    counterparty: null,
    description,
  });
  const context = (ownSources?: ReadonlySet<string>) => ({
    today: "2026-10-20",
    cards: new Set([CARD]),
    proposed: new Set<string>(),
    numbers,
    ...(ownSources ? { ownSources } : {}),
  });
  const marked = (tx: SingleTransaction, ownSources?: ReadonlySet<string>) =>
    oneSidedToFlag([tx], context(ownSources)).some((i) => "mark" in i && i.mark === true);

  it("IMP-03@PoC AC15: a masked book line (…1234) with the own numbers known is flagged, never marked", () => {
    expect(marked(t("Zahlungseingang …1234"))).toBe(false);
    expect(oneSidedToFlag([t("Zahlungseingang …1234")], context())).toHaveLength(1);
  });

  it("IMP-03@PoC AC15: a key of another batch, or of a line not from a batch, marks nothing", () => {
    const key = lineKey({
      importBatchId: OTHER,
      accountId: CARD,
      date: "2026-10-20",
      amount: Money.of("600.00", "EUR"),
    });
    expect(marked(t("Zahlungseingang …1234"), new Set([key]))).toBe(false);
    const nullKey = lineKey({
      importBatchId: null,
      accountId: CARD,
      date: "2026-10-20",
      amount: Money.of("600.00", "EUR"),
    });
    expect(marked(t("Zahlungseingang …1234", BATCH), new Set([nullKey]))).toBe(false);
  });

  it("IMP-03@PoC AC15: this batch's key marks its line (control)", () => {
    const key = lineKey({
      importBatchId: BATCH,
      accountId: CARD,
      date: "2026-10-20",
      amount: Money.of("600.00", "EUR"),
    });
    expect(marked(t("Zahlungseingang …1234"), new Set([key]))).toBe(true);
  });
});
