import { describe, expect, it } from "vitest";
import { autoMarkedOneSided } from "../../transactions/domain/one-sided.ts";
import { namesOwnAccount } from "./one-sided.ts";

const CURRENT = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-000000000002";
const SAVINGS = "00000000-0000-4000-8000-000000000003";
const IBAN = "UA213223130000026007233566001";

describe("SEC-793 IMP-03@PoC FR 15 (marking only): a card payment names an own account only by its number", () => {
  it("SEC-793: an account with no full number kept never matches by an empty number", () => {
    const numbers = [{ accountId: SAVINGS, last4: null, full: null }];
    expect(namesOwnAccount("Zahlungseingang", CARD, numbers)).toBe(false);
  });

  it("SEC-793: a full number shorter than 15 characters never counts; 15 does", () => {
    const short = [{ accountId: CURRENT, last4: null, full: "12345678901234" }];
    expect(namesOwnAccount("Zahlungseingang 12345678901234", CARD, short)).toBe(false);
    const fifteen = [{ accountId: CURRENT, last4: null, full: "123456789012345" }];
    expect(namesOwnAccount("Zahlungseingang 123456789012345", CARD, fifteen)).toBe(true);
  });

  it("SEC-793: the IBAN matches in any case and with dashes", () => {
    const numbers = [{ accountId: CURRENT, last4: "6001", full: IBAN }];
    expect(namesOwnAccount("zahlungseingang ua21-3223-1300-0002-6007-2335-6600-1", CARD, numbers)).toBe(true);
  });

  it("SEC-793: a mask needs its 4 characters to end there and at least 2 mask signs", () => {
    const numbers = [{ accountId: CURRENT, last4: "6001", full: null }];
    expect(namesOwnAccount("Zahlungseingang ****60012", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("Zahlungseingang *6001", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("Zahlungseingang 6001", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("Zahlungseingang ****6001", CARD, numbers)).toBe(true);
  });

  it("SEC-793: the 4 last characters inside a longer foreign IBAN are no mask", () => {
    const numbers = [{ accountId: CURRENT, last4: "6001", full: IBAN }];
    expect(namesOwnAccount("Zahlungseingang DE89370400440532016001", CARD, numbers)).toBe(false);
  });

  it("SEC-793: a dismissed («Це не переказ») or flagged transaction is never marked by the system", () => {
    expect(autoMarkedOneSided({ state: "dismissed", evidence: [] } as never, ["card-payment"])).toBeNull();
    expect(
      autoMarkedOneSided({ state: "flagged", evidence: ["card-payment"] } as never, ["card-payment"]),
    ).toBeNull();
    expect(autoMarkedOneSided(null, ["card-payment", "own-account-number"])).toEqual({
      state: "marked",
      evidence: ["card-payment", "own-account-number"],
    });
  });
});

describe("SEC-793 probes: a word ending in «xx» is no mask", () => {
  it("SEC-793: «Foxx 2026» does not name the account ending 2026", () => {
    const numbers = [{ accountId: CURRENT, last4: "2026", full: null }];
    expect(namesOwnAccount("Zahlungseingang Foxx 2026", CARD, numbers)).toBe(false);
    expect(namesOwnAccount("Zahlungseingang XXXX 2026", CARD, numbers)).toBe(true);
    expect(namesOwnAccount("Zahlungseingang Karte****2026", CARD, numbers)).toBe(true);
  });
});
