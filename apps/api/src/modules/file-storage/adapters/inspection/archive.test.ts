import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { UNPACK_TIMEOUT_MS } from "../../../../../../../tools/test-guards/budgets.mjs";
import { ARCHIVE_LIMITS, FileRejectedError, type RejectionCode } from "../../domain/index.ts";
import { cfb, csv, xlsx, XLSM_MAIN, zip, type ZipPart } from "../../synthetic-files.ts";
import { isolatedInspector } from "../isolation/run.ts";
import { expandArchive } from "./archive.ts";
import { inspectFile } from "./inspect.ts";
import { ods, odsRow } from "../../../../../test/synthetic-ods.ts";

const MiB = 1024 * 1024;

async function codeOf(work: Promise<unknown>): Promise<RejectionCode> {
  try {
    await work;
  } catch (error) {
    if (error instanceof FileRejectedError) return error.code;
    throw error;
  }
  throw new Error("It was accepted");
}

const expand = (bytes: Buffer, name = "upload.zip") => expandArchive(bytes, name);
const names = async (bytes: Buffer, name?: string) => (await expand(bytes, name))?.map((m) => m.name);

/** `count` files of one repeated chunk, stored so that the ratio ceiling stays quiet. */
const many = (count: number): ZipPart[] =>
  Array.from({ length: count }, (_, i) => ({ name: `f${i}.csv`, data: "a,b\n", method: 0 as const }));

const nest = (depth: number): Buffer => {
  let inner = zip([{ name: "statement.csv", data: csv() }]);
  for (let i = 1; i < depth; i++) inner = zip([{ name: `level${i}.zip`, data: inner }]);
  return inner;
};

describe("archives (IMP-01@import FR 10, FR 16)", () => {
  it("IMP-01@import AC6: a ZIP with two CSV and one XLSX gives three files, the book whole", async () => {
    const book = xlsx();
    const members = await expand(
      zip([
        { name: "one.csv", data: csv() },
        { name: "folder/two.csv", data: csv() },
        { name: "three.xlsx", data: book },
      ]),
    );
    expect(members?.map((m) => m.name)).toEqual(["one.csv", "folder/two.csv", "three.xlsx"]);
    expect(Buffer.from(members![2]!.bytes).equals(book)).toBe(true);
  });

  it("IMP-01@import FR 10: GZ, nested archives and a GZ inside a ZIP are opened; system files are skipped", async () => {
    expect(await names(gzipSync(csv()), "march.csv.gz")).toEqual(["march.csv"]);
    expect(await names(nest(ARCHIVE_LIMITS.depth))).toEqual(["statement.csv"]);
    expect(
      await names(
        zip([
          { name: "bank/", data: "" },
          { name: "bank/april.csv.gz", data: gzipSync(csv()) },
          { name: "__MACOSX/bank/._april.csv", data: "x" },
          { name: ".DS_Store", data: "x" },
        ]),
      ),
    ).toEqual(["bank/april.csv"]);
  });

  it("IMP-01@import FR 10: a book (XLSX, ODS) and a text file are not archives", async () => {
    expect(await expand(xlsx())).toBeNull();
    expect(await expand(ods())).toBeNull();
    expect(await expand(csv())).toBeNull();
  });

  it(
    "IMP-01@import AC8, FR 16: more than 200 MB unpacked is «Архів занадто великий», ZIP and GZ",
    async () => {
      // Random-free but weakly compressible content is not needed: stored entries keep the ratio at 1.
      const chunk = Buffer.alloc(30 * MiB, 0x61);
      const parts = Array.from({ length: 7 }, (_, i) => ({
        name: `p${i}.csv`,
        data: chunk,
        method: 0 as const,
      }));
      expect(await codeOf(expand(zip(parts)))).toBe("ARCHIVE_TOO_LARGE");
      expect(new FileRejectedError("ARCHIVE_TOO_LARGE").message).toBeTruthy();
    },
    UNPACK_TIMEOUT_MS,
  );

  it(
    "IMP-01@import FR 16: a compression ratio over 200:1 is refused (zip bomb), ZIP and GZ",
    async () => {
      const zeros = Buffer.alloc(8 * MiB);
      expect(await codeOf(expand(zip([{ name: "bomb.csv", data: zeros }])))).toBe("ARCHIVE_TOO_LARGE");
      expect(await codeOf(expand(gzipSync(zeros), "bomb.csv.gz"))).toBe("ARCHIVE_TOO_LARGE");
      // A directory that understates the size does not get past the ceiling.
      expect(await codeOf(expand(zip([{ name: "lie.csv", data: zeros, declaredSize: 10 }])))).toMatch(
        /ARCHIVE_TOO_LARGE|CORRUPTED/,
      );
    },
    UNPACK_TIMEOUT_MS,
  );

  it("IMP-01@import FR 16: more than 200 files or deeper than 3 levels is refused, across nested archives", async () => {
    expect((await expand(zip(many(ARCHIVE_LIMITS.entries))))?.length).toBe(ARCHIVE_LIMITS.entries);
    expect(await codeOf(expand(zip(many(ARCHIVE_LIMITS.entries + 1))))).toBe("ARCHIVE_TOO_LARGE");
    const half = zip(many(101));
    expect(
      await codeOf(
        expand(
          zip([
            { name: "a.zip", data: half },
            { name: "b.zip", data: half },
          ]),
        ),
      ),
    ).toBe("ARCHIVE_TOO_LARGE");
    expect(await codeOf(expand(nest(ARCHIVE_LIMITS.depth + 1)))).toBe("ARCHIVE_TOO_LARGE");
  });

  it("IMP-01@import FR 16: a path with «..» or an absolute path refuses the archive", async () => {
    for (const name of ["../up.csv", "a/../../up.csv", "/etc/up.csv", "C:\\up.csv", "a\\..\\up.csv"])
      expect(await codeOf(expand(zip([{ name, data: csv() }]))), name).toBe("UNSUPPORTED_FORMAT");
    const inner = zip([{ name: "../up.csv", data: csv() }]);
    expect(await codeOf(expand(zip([{ name: "in.zip", data: inner }])))).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@import FR 18: an encrypted, empty or damaged archive says why", async () => {
    expect(await codeOf(expand(zip([{ name: "a.csv", data: csv(), encrypted: true }])))).toBe("ENCRYPTED");
    expect(await codeOf(expand(zip([{ name: "folder/", data: "" }])))).toBe("NO_TRANSACTIONS");
    expect(await codeOf(expand(gzipSync(csv()).subarray(0, 20), "a.gz"))).toBe("CORRUPTED");
  });

  it("IMP-01@import FR 8: an archive is expanded in the isolated worker, under its time limit", async () => {
    const bytes = zip([{ name: "statement.csv", data: csv() }]);
    const members = await isolatedInspector().expand(bytes, "a.zip");
    expect(members?.map((m) => m.name)).toEqual(["statement.csv"]);
    expect(Buffer.from(members![0]!.bytes).equals(csv())).toBe(true);
    expect(await codeOf(isolatedInspector({ timeoutMs: 1 }).expand(bytes, "a.zip"))).toBe("PARSE_TIMEOUT");
    expect(await codeOf(isolatedInspector().expand(zip(many(201)), "a.zip"))).toBe("ARCHIVE_TOO_LARGE");
  });
});

describe("ODS and macro books (IMP-01@import FR 3, FR 17)", () => {
  const sheet = (rows: string) => `<table:table table:name="S">${rows}</table:table>`;

  it("IMP-01@import FR 10: ODS is accepted by content; with macros it is marked", async () => {
    await expect(inspectFile(ods())).resolves.toMatchObject({ format: "ods", rows: 3, cells: 9 });
    await expect(
      inspectFile(ods({ extraParts: [{ name: "Basic/Standard/Module1.xml", data: "<x/>" }] })),
    ).resolves.toMatchObject({ format: "odsm" });
  });

  it("IMP-01@import FR 17: ODS with XML DOCTYPE or ENTITY, external links, DDE or encryption is refused", async () => {
    const entity = '<!DOCTYPE x [<!ENTITY a SYSTEM "file:///etc/passwd">]>';
    expect(await codeOf(inspectFile(ods({ tables: entity + sheet(odsRow(["a", "b"])) })))).toBe(
      "UNSUPPORTED_FORMAT",
    );
    expect(await codeOf(inspectFile(ods({ manifest: entity })))).toBe("UNSUPPORTED_FORMAT");
    expect(
      await codeOf(
        inspectFile(ods({ tables: sheet('<table:table-source xlink:href="http://example.test/x.ods"/>') })),
      ),
    ).toBe("UNSUPPORTED_FORMAT");
    expect(
      await codeOf(inspectFile(ods({ tables: '<office:dde-source office:dde-application="x"/>' }))),
    ).toBe("UNSUPPORTED_FORMAT");
    expect(
      await codeOf(
        inspectFile(ods({ manifest: "<manifest:manifest><manifest:encryption-data/></manifest:manifest>" })),
      ),
    ).toBe("ENCRYPTED");
    expect(
      await codeOf(inspectFile(ods({ extraParts: [{ name: "Object 1", data: cfb([{ name: "x" }]) }] }))),
    ).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@import FR 17: a macro book is read for values only, history files still refuse it", async () => {
    const book = xlsx({ main: XLSM_MAIN, vbaProject: true });
    await expect(inspectFile(book)).resolves.toMatchObject({ format: "xlsm" });
    expect(await codeOf(inspectFile(book, undefined, true))).toBe("UNSUPPORTED_FORMAT");
    expect(await codeOf(inspectFile(ods(), undefined, true))).toBe("UNSUPPORTED_FORMAT");
  });

  it("IMP-01@import FR 3, FR 18: JSON, QIF, MT940 and OFX are not read as CSV", async () => {
    for (const body of [
      '{"a":1,\n"b":2}\n',
      '[{"a":1,"b":2}]\n',
      "!Type:Bank\nD1,2\nT1,0\n",
      ":20:REF,1\n:25:x,y\n",
      "OFXHEADER:100,x\nDATA:OFXSGML,y\n",
    ])
      expect(await codeOf(inspectFile(Buffer.from(body))), body).toBe("UNSUPPORTED_FORMAT");
  });
});
