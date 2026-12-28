/** ENG-12@engine FR 12: how a file of the new engine ends, in the terms of the common measure. SYNTHETIC rows. */
import { describe, expect, it } from "vitest";

import { readEngineFile } from "../../../src/modules/file-parsers/application/index.ts";
import type { EngineOpenField, EngineReading } from "../../../src/modules/file-parsers/application/index.ts";
import { zlibUnzip } from "../../../src/modules/file-parsers/adapters/excel/unzip.ts";
import { UPLOADED } from "./defect.test-helper.ts";
import { balanceOfReading, outcomeOfFields } from "./engine-next.ts";

const field = (over: Partial<Record<keyof EngineOpenField, unknown>>) =>
  ({
    field: "amount",
    table: 0,
    block: null,
    blocks: true,
    variants: [{}],
    example: null,
    ...over,
  }) as unknown as EngineOpenField;

describe("ENG-12@engine FR 12: the outcome counts the questions of the card", () => {
  it("ENG-12@engine FR 12: none, one tap, several; no variant is rules; the owner is no tap", () => {
    expect(outcomeOfFields([], false)).toBe("none");
    expect(outcomeOfFields([field({ field: "owner" }), field({ field: "account-currency" })], false)).toBe(
      "none",
    );
    expect(outcomeOfFields([field({}), field({ blocks: false })], false)).toBe("one-tap");
    expect(outcomeOfFields([field({}), field({ field: "number" })], false)).toBe("several");
    expect(outcomeOfFields([field({ variants: [] })], true)).toBe("rules");
  });

  it("ENG-12@engine FR 12: a balance is verified only where every group is, and absent where none is printed", () => {
    const lines = ["Date,Description,Amount", "13/04/2026,SAMPLE A,-5.00", "15/06/2026,SAMPLE B,-6.00"];
    const input = { uploadedOn: UPLOADED, country: null, account: null };
    const reading = readEngineFile(new TextEncoder().encode(lines.join("\n") + "\n"), input, {}, zlibUnzip);
    const [group] = reading.status.groups;
    const of = (...statuses: string[]) =>
      balanceOfReading({
        ...reading,
        status: { ...reading.status, groups: statuses.map((status) => ({ ...group!, status })) },
      } as unknown as EngineReading);
    expect(of("verified")).toBe("verified");
    expect(of("verified", "unverified")).toBe("no-balances");
    expect(balanceOfReading(reading)).toBe("no-balances");
  });
});
