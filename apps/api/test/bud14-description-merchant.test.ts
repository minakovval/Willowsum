import { describe, expect, it } from "vitest";
import { createImportMerchants } from "../src/modules/categorization/index.ts";
import { normalizeDescription } from "../src/modules/merchants/index.ts";
import { withDescriptionMerchants, type ApplyRow } from "../src/modules/import-sessions/application/apply.ts";

/** Module merchants' read-only directory over the real cleaning, plus a rename a user made («Acme Energy» → «Світло»). */
const directory = (renamed: Record<string, string> = {}) => ({
  async knownMerchants(_household: string, texts: readonly string[]) {
    const out = new Map<string, { id: string | null; name: string }>();
    for (const t of texts) {
      const n = normalizeDescription(t);
      if (n !== null) out.set(t, { id: null, name: renamed[n.name] ?? n.name });
    }
    return out;
  },
});

const row = (n: number, description: string | null, counterparty: string | null = null): ApplyRow =>
  ({ row: n, description, counterparty }) as unknown as ApplyRow;

const analysis = (roles: string[]) =>
  ({ columns: roles.map((r) => ({ role: { chosen: { value: r } } })) }) as never;

async function run(rows: ApplyRow[], roles: string[], renamed: Record<string, string> = {}) {
  const merchants = createImportMerchants(directory(renamed));
  const out = await withDescriptionMerchants({ rows }, analysis(roles), {
    merchantsOf: (d) => merchants.merchantsOf("h", d),
  });
  return out.rows;
}

describe("BUD-14@PoC FR 19: the merchant from the description (unit)", () => {
  it("BUD-14@PoC FR 19 / AC20: without a counterparty column the counterparty is the history's merchant of the description", async () => {
    const rows = await run([row(1, "D 0012345678 ACME ENERGY")], ["date", "amount", "description"]);
    expect(rows[0]!.counterparty).toBe("Acme Energy");
    expect(rows[0]!.description).toBe("D 0012345678 ACME ENERGY");
  });

  it("BUD-14@PoC FR 19: the name is the one the space shows the merchant by, as in the history", async () => {
    const rows = await run([row(1, "D 0012345678 ACME ENERGY")], ["description"], {
      "Acme Energy": "Світло",
    });
    expect(rows[0]!.counterparty).toBe("Світло");
  });

  it("BUD-14@PoC FR 19: an empty text or one with nothing left once cleaned gives no merchant", async () => {
    const rows = await run([row(1, null), row(2, "****"), row(3, "  ")], ["description"]);
    expect(rows.map((r) => r.counterparty)).toEqual([null, null, null]);
  });

  it("BUD-14@PoC FR 19: a file WITH a counterparty column is unchanged", async () => {
    const input = [row(1, "D 0012345678 ACME ENERGY", null)];
    const rows = await run(input, ["description", "counterparty"]);
    expect(rows).toBe(input);
  });

  it("BUD-14@PoC FR 19: a counterparty the row already has (the recipe's extraction) is kept", async () => {
    const rows = await run([row(1, "D 0012345678 ACME ENERGY", "Власний")], ["description"]);
    expect(rows[0]!.counterparty).toBe("Власний");
  });
});
