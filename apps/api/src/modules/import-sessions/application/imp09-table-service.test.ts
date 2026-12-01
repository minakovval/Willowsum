import { describe, expect, it } from "vitest";
import { StatementParseError, type OriginalReader, type TableWindow } from "../../file-parsers/index.ts";
import { FileNotFoundError } from "../../file-storage/index.ts";
import { createOriginalService } from "../adapters/original.ts";
import { maskedTable } from "./original.ts";

// A synthetic IBAN built so no real-looking literal sits in the source.
const IBAN = ["UA", "00", "111111", "0000000", "222222", "334821"].join("");
const WINDOW: TableWindow = {
  sheets: ["Виписка"],
  sheet: "Виписка",
  totalRows: 1,
  from: 1,
  columns: 1,
  width: 1,
  rows: [{ row: 1, cells: [`Платіж ${IBAN}`] }],
};

const serviceWith = (readTable: OriginalReader["readTable"], read: () => Promise<Buffer>) =>
  createOriginalService({
    files: { read },
    recipes: { forUsed: async () => null },
    reader: { readOriginal: async () => Promise.reject(new Error("unused")), readTable },
  });
const ask = (s: ReturnType<typeof serviceWith>) => s.table("h", "f", { from: 1, rows: 10 });
const bytes = async () => Buffer.from([1]);

describe("IMP-09@PoC FR 2: the service of the raw table", () => {
  it("IMP-09@PoC FR 2: an original that is gone, a text file and an unknown sheet are «not found»; any other refusal goes up", async () => {
    expect(await ask(serviceWith(async (load) => (await load(), WINDOW), bytes))).toBe(WINDOW);
    expect(
      await ask(
        serviceWith(
          async (load) => (await load(), WINDOW),
          () => Promise.reject(new FileNotFoundError()),
        ),
      ),
    ).toBeNull();
    for (const code of ["NOT_A_SHEET", "UNKNOWN_SHEET"] as const)
      expect(await ask(serviceWith(() => Promise.reject(new StatementParseError(code)), bytes))).toBeNull();
    await expect(
      ask(serviceWith(() => Promise.reject(new StatementParseError("CORRUPTED")), bytes)),
    ).rejects.toMatchObject({ code: "CORRUPTED" });
  });

  it("IMP-09@PoC FR 2: every cell of the window is masked — an IBAN keeps its last 4 characters", () => {
    expect(maskedTable(WINDOW).rows[0]!.cells[0]).toBe("Платіж …4821");
  });
});
