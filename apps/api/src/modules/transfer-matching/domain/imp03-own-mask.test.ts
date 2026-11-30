import { describe, expect, it } from "vitest";
import { namesOwnAccount } from "./one-sided.ts";

const CARD = "00000000-0000-4000-8000-000000000002";
const CURRENT = "00000000-0000-4000-8000-000000000001";
const SAVINGS = "00000000-0000-4000-8000-000000000003";
const TEXT = "Zahlungseingang ****1234";

describe("IMP-03@PoC FR 15 (own-account mask match): an ambiguous mask is never marked as a transfer", () => {
  it("IMP-03@PoC FR 15 (own-account mask match): a unique mask of another own account still marks", () => {
    const numbers = [
      { accountId: CARD, last4: "9999", full: null },
      { accountId: CURRENT, last4: "1234", full: null },
    ];
    expect(namesOwnAccount(TEXT, CARD, numbers)).toBe(true);
  });

  it("IMP-03@PoC FR 15 (own-account mask match): two own accounts sharing the last 4 digits do not mark by the mask", () => {
    const numbers = [
      { accountId: CURRENT, last4: "1234", full: null },
      { accountId: SAVINGS, last4: "1234", full: null },
    ];
    expect(namesOwnAccount(TEXT, CARD, numbers)).toBe(false);
  });

  it("IMP-03@PoC FR 15 (own-account mask match): a mask equal to the source card's last 4 does not mark", () => {
    const numbers = [{ accountId: CARD, last4: "1234", full: null }];
    expect(namesOwnAccount(TEXT, CARD, numbers)).toBe(false);
  });

  it("IMP-03@PoC FR 15 (own-account mask match): another own account sharing the last 4 with the source card is ambiguous", () => {
    const numbers = [
      { accountId: CARD, last4: "1234", full: null },
      { accountId: CURRENT, last4: "1234", full: null },
    ];
    expect(namesOwnAccount(TEXT, CARD, numbers)).toBe(false);
  });

  it("IMP-03@PoC FR 15 (own-account mask match): the full IBAN of one account still marks when its last 4 are shared", () => {
    const iban = "UA213223130000026007233561234";
    const numbers = [
      { accountId: CURRENT, last4: "1234", full: iban },
      { accountId: SAVINGS, last4: "1234", full: null },
    ];
    expect(namesOwnAccount(`Zahlungseingang ${iban}`, CARD, numbers)).toBe(true);
  });

  it("IMP-03@PoC FR 15 (own-account mask match): the source card's own full number in its line does not mark", () => {
    const own = "DE00000000000000009999";
    const numbers = [
      { accountId: CARD, last4: "9999", full: own },
      { accountId: CURRENT, last4: "5678", full: null },
    ];
    expect(namesOwnAccount(`Zahlungseingang ${own}`, CARD, numbers)).toBe(false);
  });

  it("IMP-03@PoC FR 15 (own-account mask match): a letter mask matches the stored last 4 in any letter case", () => {
    const numbers = [
      { accountId: CARD, last4: "9999", full: null },
      { accountId: CURRENT, last4: "ab12", full: null },
    ];
    expect(namesOwnAccount("Zahlungseingang ****AB12", CARD, numbers)).toBe(true);
  });
});

describe("IMP-03@PoC AC15 (the form an import writes): «…1234»", () => {
  it("IMP-03@PoC AC15: the mask «…1234» of an applied batch's line names the account ending so; a word after an ellipsis does not", () => {
    const numbers = [
      { accountId: CARD, last4: "9999", full: null },
      { accountId: CURRENT, last4: "1234", full: null },
    ];
    expect(namesOwnAccount("Zahlungseingang …1234", CARD, numbers)).toBe(true);
    expect(namesOwnAccount("Zahlungseingang …12345", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("Zahlungseingang … 1234", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("Zahlungseingang …5678", CARD, numbers)).toBe(false);
  });
});
