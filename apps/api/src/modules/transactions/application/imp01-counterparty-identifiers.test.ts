import { describe, expect, it } from "vitest";
import { identifierHash, protectIdentifiers, type IdentifiersTx } from "./counterparty-identifiers.ts";

/** IMP-01@import FR 24: in memory; synthetic values. */
const none: IdentifiersTx = {
  hashSecret: async () => null,
  keepHashSecret: async (_householdId, sealed) => sealed,
  insertIdentifiers: async () => undefined,
  ibanHashes: async () => [],
  counterpartiesOf: async () => [],
};

describe("IMP-01@import FR 24: protecting the identifiers of an import's rows", () => {
  it("IMP-01@import FR 24: without the space's keys a row with an identifier is refused, the error names no value", async () => {
    const error = await protectIdentifiers(undefined, none, "h", [
      { code: { value: "1234567890", edrpou: false } },
    ]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error)).not.toContain("1234567890");
  });

  it("IMP-01@import FR 24: rows without an identifier read no key; a text that is no IBAN is not kept", async () => {
    expect(await protectIdentifiers(undefined, none, "h", [undefined, { iban: "ТОВ Ромашка" }])).toEqual([
      null,
      null,
    ]);
  });

  it("IMP-01@import AC29: the hash depends on the space's secret and on the kind", () => {
    const [a, b] = ["c2VjcmV0LWE", "c2VjcmV0LWI"];
    expect(identifierHash(a!, "code", "12345678")).toEqual(identifierHash(a!, "code", "12345678"));
    expect(identifierHash(a!, "code", "12345678")).not.toEqual(identifierHash(b!, "code", "12345678"));
    expect(identifierHash(a!, "code", "12345678")).not.toEqual(identifierHash(a!, "iban", "12345678"));
  });
});
