import { describe, expect, it } from "vitest";
import { keyOfBankCategory } from "./dictionary.ts";

/** BUD-01@PoC FR 4 (security review #788): the bank's label from a statement file is data, never a key of the object. */
describe("BUD-01@PoC FR 4: a bank's category label maps only to a listed key", () => {
  it("BUD-01@PoC FR 4: a label that names a property of every object gives no key", () => {
    for (const label of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"])
      expect(keyOfBankCategory(label)).toBeNull();
  });
});
