import { describe, expect, it } from "vitest";
import {
  accountsNamedByIban,
  identifierHash,
  type IdentifiersTx,
  type OwnAccountIban,
} from "./counterparty-identifiers.ts";

/** IMP-03@import FR 26: which account a transaction's counterparty IBAN is of — by the space's keyed hash, without I/O. */
const SECRET = Buffer.alloc(32, 7).toString("base64url");
const IBAN_B = "GB82WEST12345698765432";
/** Another IBAN with the same last 4 characters. */
const SAME_TAIL = "DE89370400440532015432";
const keys = { open: async () => SECRET };
const tx = (ibans: Record<string, string>, secret: string | null = "sealed") =>
  ({
    hashSecret: async () => secret,
    ibanHashes: async (_h: string, ids: readonly string[]) =>
      ids.flatMap((id) =>
        ibans[id] ? [{ transactionId: id, hash: identifierHash(SECRET, "iban", ibans[id]) }] : [],
      ),
  }) as unknown as IdentifiersTx;
const accounts = (list: OwnAccountIban[]) => async () => list;
const plain = (m: ReadonlyMap<string, ReadonlySet<string>>) => [...m].map(([k, v]) => [k, [...v]]);

describe("IMP-03@import FR 26: the accounts a counterparty's IBAN names", () => {
  it("IMP-03@import AC30: the full IBAN of an account names it, however the account's number is spaced", async () => {
    const named = await accountsNamedByIban(
      keys,
      tx({ t1: IBAN_B }),
      "h",
      ["t1", "t2"],
      accounts([
        { accountId: "b", full: IBAN_B.replace(/(.{4})/g, "$1 ").trim() },
        { accountId: "c", full: null },
      ]),
    );
    expect(plain(named)).toEqual([["t1", ["b"]]]);
  });

  it("IMP-03@import AC31: the same last 4 characters alone name no account", async () => {
    const named = await accountsNamedByIban(
      keys,
      tx({ t1: SAME_TAIL }),
      "h",
      ["t1"],
      accounts([{ accountId: "b", full: IBAN_B }]),
    );
    expect(named.size).toBe(0);
  });

  it("IMP-03@import FR 26: no IBAN or no secret of the space — no account's number is opened", async () => {
    let opened = 0;
    const counted = async () => (opened++, [{ accountId: "b", full: IBAN_B }]);
    for (const [db, ids] of [
      [tx({}), ["t1"]],
      [tx({ t1: IBAN_B }), []],
      [tx({ t1: IBAN_B }, null), ["t1"]],
    ] as const)
      expect((await accountsNamedByIban(keys, db, "h", ids, counted)).size).toBe(0);
    expect(opened).toBe(0);
  });
});
