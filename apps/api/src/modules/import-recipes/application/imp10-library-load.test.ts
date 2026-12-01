import { describe, expect, it } from "vitest";
import type { PlatformEntryInput } from "../../audit/index.ts";
import {
  describeProblem,
  LibraryLoadError,
  loadLibrary,
  type LibraryLatest,
  type LibraryRowState,
  type LibraryStore,
  type LibrarySource,
  type NewLibraryVersion,
} from "./index.ts";

interface Row extends NewLibraryVersion {
  id: string;
  state: LibraryRowState;
}

/** The library's table in memory: the loader's transaction either commits its writes or leaves nothing. */
function memory() {
  let rows: Row[] = [];
  let n = 0;
  const store: LibraryStore = {
    async transaction(work) {
      const before = rows.map((r) => ({ ...r }));
      try {
        return await work({
          lock: async () => undefined,
          latest: async (key) => {
            const mine = rows
              .filter((r) => r.file.key === key)
              .sort((a, b) => b.file.version - a.file.version);
            const r = mine[0];
            return r
              ? ({
                  id: r.id,
                  version: r.file.version,
                  state: r.state,
                  contentHash: r.contentHash,
                } satisfies LibraryLatest)
              : null;
          },
          insert: async (v) => {
            const id = `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
            rows.push({ ...v, id, state: v.file.status });
            return id;
          },
          replacePublished: async (key) => {
            const r = rows.find((x) => x.file.key === key && x.state === "published");
            if (!r) return null;
            r.state = "replaced";
            return { id: r.id, version: r.file.version };
          },
        });
      } catch (error) {
        rows = before;
        throw error;
      }
    },
  };
  return { store, rows: () => rows };
}

const entries: PlatformEntryInput[] = [];
const audit = {
  recordPlatform: async (e: PlatformEntryInput) => {
    entries.push(e);
    return {} as never;
  },
};

const FP = `fp1:${"b".repeat(64)}`;
const file = (over: Record<string, unknown> = {}): LibrarySource => ({
  file: `templates/${String(over["key"] ?? "synthetic-a")}.json`,
  text: JSON.stringify({
    key: "synthetic-a",
    version: 1,
    status: "published",
    name: "Synthetic A",
    institution: "Synthetic Bank",
    country: "UA",
    fingerprint: FP,
    validFrom: "2026-01-01",
    validTo: null,
    autoApply: false,
    note: "",
    recipe: { schemaVersion: 1, file: { delimiter: ";" } },
    ...over,
  }),
});

const load = (m: ReturnType<typeof memory>, ...sources: LibrarySource[]) =>
  loadLibrary({ store: m.store, audit }, sources);
const problemsOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (error) {
    if (error instanceof LibraryLoadError) return error.problems.map((x) => `${x.file} ${x.code} ${x.path}`);
    throw error;
  }
  return null;
};

describe("IMP-10@PoC FR 3, FR 5: versions and the idempotent load", () => {
  it("IMP-10@PoC AC7: the load run again without changes creates 0 versions and changes nothing", async () => {
    const m = memory();
    const first = await load(m, file(), file({ key: "synthetic-b", name: "Synthetic B" }));
    expect(first.created).toHaveLength(2);
    const snapshot = JSON.stringify(m.rows());
    entries.length = 0;
    const again = await load(m, file(), file({ key: "synthetic-b", name: "Synthetic B" }));
    expect(again).toEqual({ created: [], replaced: [], unchanged: 2 });
    expect(JSON.stringify(m.rows())).toBe(snapshot);
    expect(entries).toEqual([]);
  });

  it("IMP-10@PoC AC4: a changed file as version 4 gives version 4 «опубліковано» and version 3 «замінено»", async () => {
    const m = memory();
    for (const version of [1, 2, 3]) await load(m, file({ version, note: `v${version}` }));
    expect(m.rows().map((r) => [r.file.version, r.state])).toEqual([
      [1, "replaced"],
      [2, "replaced"],
      [3, "published"],
    ]);
    const result = await load(m, file({ version: 4, note: "changed" }));
    expect(result.created).toEqual([
      { key: "synthetic-a", version: 4, state: "published", withdrawn: false },
    ]);
    expect(result.replaced).toEqual([{ key: "synthetic-a", version: 3 }]);
    expect(
      m
        .rows()
        .map((r) => [r.file.version, r.state])
        .slice(2),
    ).toEqual([
      [3, "replaced"],
      [4, "published"],
    ]);
  });

  it("IMP-10@PoC FR 3: a changed file under the same version is an error and the loaded version is not touched", async () => {
    const m = memory();
    await load(m, file());
    const before = JSON.stringify(m.rows());
    expect(await problemsOf(load(m, file({ note: "edited" })))).toEqual([
      "templates/synthetic-a.json VERSION_CONTENT_CHANGED version",
    ]);
    expect(JSON.stringify(m.rows())).toBe(before);
    // The same content in another key order or layout is the same file.
    const reordered: LibrarySource = {
      file: "templates/synthetic-a.json",
      text: JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(file().text)).reverse()), null, 4),
    };
    expect((await load(m, reordered)).unchanged).toBe(1);
  });

  it("IMP-10@PoC FR 3: an older version than the loaded one (a downgrade) and a gap in the versions are errors", async () => {
    const m = memory();
    await load(m, file({ version: 1 }));
    await load(m, file({ version: 2, note: "2" }));
    expect(await problemsOf(load(m, file({ version: 1 })))).toEqual([
      "templates/synthetic-a.json VERSION_DOWNGRADE version",
    ]);
    expect(await problemsOf(load(m, file({ version: 4, note: "4" })))).toEqual([
      "templates/synthetic-a.json VERSION_GAP version",
    ]);
    expect(await problemsOf(load(m, file({ key: "synthetic-new", version: 2 })))).toEqual([
      "templates/synthetic-new.json VERSION_GAP version",
    ]);
    expect(m.rows()).toHaveLength(2);
  });

  it("IMP-10@PoC FR 3: files marked published are published, the rest stay drafts and replace nothing", async () => {
    const m = memory();
    await load(m, file());
    await load(m, file({ version: 2, status: "draft", note: "draft" }));
    expect(m.rows().map((r) => [r.file.version, r.state])).toEqual([
      [1, "published"],
      [2, "draft"],
    ]);
    // A later published version replaces the published one, the draft stays what it was.
    await load(m, file({ version: 3, note: "3" }));
    expect(m.rows().map((r) => [r.file.version, r.state])).toEqual([
      [1, "replaced"],
      [2, "draft"],
      [3, "published"],
    ]);
  });

  it("IMP-10@PoC FR 5, EC1: a version marked «виведено з обігу» is loaded as published-and-withdrawn and replaces the previous one", async () => {
    const m = memory();
    await load(m, file());
    const result = await load(m, file({ version: 2, withdrawn: true }));
    expect(result.created).toEqual([{ key: "synthetic-a", version: 2, state: "published", withdrawn: true }]);
    expect(m.rows().map((r) => [r.file.version, r.state, r.file.withdrawn])).toEqual([
      [1, "replaced", false],
      [2, "published", true],
    ]);
  });
});

describe("IMP-10@PoC FR 6: a bad file fails the whole load, naming file, code and field", () => {
  it("IMP-10@PoC AC5: a file without a fingerprint is refused with an error naming the file and the field «Відбиток»; nothing is loaded", async () => {
    const m = memory();
    const { text } = file({ key: "synthetic-nofp" });
    const broken = {
      file: "templates/synthetic-nofp.json",
      text: JSON.stringify({ ...JSON.parse(text), fingerprint: undefined }),
    };
    let error: unknown;
    try {
      await load(m, file(), broken);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(LibraryLoadError);
    const message = (error as Error).message;
    expect(message).toContain("templates/synthetic-nofp.json");
    expect(message).toContain("REQUIRED at fingerprint");
    expect(message).toContain("Відбиток");
    expect(m.rows()).toEqual([]);
  });

  it("IMP-10@PoC FR 6: a wrong date range, a wrong key and a taken key (two files) are refused together, each with its file", async () => {
    const m = memory();
    const problems = await problemsOf(
      load(
        m,
        file({ key: "synthetic-range", validFrom: "2026-05-01", validTo: "2026-04-01" }),
        file({ key: "Bad Key" }),
        file({ key: "synthetic-dup" }),
        { ...file({ key: "synthetic-dup" }), file: "templates/other-copy.json" },
        { file: "templates/notjson.json", text: "{ nope" },
      ),
    );
    expect(problems).toEqual(
      expect.arrayContaining([
        "templates/synthetic-range.json INVALID_RANGE validTo",
        "templates/Bad Key.json INVALID_KEY key",
        "templates/other-copy.json KEY_TAKEN key",
        "templates/notjson.json NOT_JSON ",
      ]),
    );
    expect(m.rows()).toEqual([]);
  });

  it("IMP-10@PoC FR 6: the recipe is checked by the module's own check, with the path inside the file", async () => {
    const m = memory();
    expect(
      await problemsOf(
        load(m, file({ recipe: { schemaVersion: 1, columns: [{ column: 0, role: "date" }] } })),
      ),
    ).toEqual(["templates/synthetic-a.json INVALID_VALUE recipe.columns[0].column"]);
    expect(
      await problemsOf(load(m, file({ recipe: { schemaVersion: 1, file: { footerPattern: "(a+)+$" } } }))),
    ).toEqual(["templates/synthetic-a.json UNSAFE_PATTERN recipe.file.footerPattern"]);
  });

  it("IMP-10@PoC FR 6: a message holds the file, the code and the path — never a value of the file", async () => {
    const m = memory();
    const secret = "SYNTHETIC-CELL-VALUE-12345";
    const e = await load(m, file({ name: `${secret}\u0000`, fingerprint: secret })).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(LibraryLoadError);
    const text = (e as LibraryLoadError).problems.map(describeProblem).join("\n");
    expect(text).not.toContain(secret);
    expect(text).toContain("fingerprint");
    const bad = await load(m, { file: "templates/x.json", text: `{"a": "${secret}" nope` }).catch(
      (x: unknown) => x,
    );
    expect((bad as Error).message).not.toContain(secret);
  });
});

describe("IMP-10@PoC FR 10: every load is in the audit log", () => {
  it("IMP-10@PoC FR 10: a created version, a publication and a replacement are entries with the key and the version, without the content", async () => {
    const m = memory();
    entries.length = 0;
    await load(m, file({ note: "SYNTHETIC-NOTE" }));
    await load(m, file({ version: 2, note: "SYNTHETIC-NOTE-2" }));
    await load(m, file({ version: 3, withdrawn: true }));
    const fields = (e: PlatformEntryInput) =>
      Object.fromEntries(e.changes.map((c) => [c.field, [c.before, c.after]]));
    expect(entries.map((e) => [e.action, e.entity.type, e.actor.kind])).toEqual([
      ["create", "import-recipes.library-template", "system"],
      ["create", "import-recipes.library-template", "system"],
      ["update", "import-recipes.library-template", "system"],
      ["create", "import-recipes.library-template", "system"],
      ["update", "import-recipes.library-template", "system"],
    ]);
    expect(fields(entries[0]!)).toMatchObject({
      key: [null, "synthetic-a"],
      version: [null, "1"],
      state: [null, "published"],
      withdrawn: [null, "false"],
    });
    expect(fields(entries[2]!)).toMatchObject({ version: ["1", "1"], state: ["published", "replaced"] });
    expect(fields(entries[3]!)).toMatchObject({ version: [null, "3"], withdrawn: [null, "true"] });
    expect(JSON.stringify(entries)).not.toContain("SYNTHETIC-NOTE");
    expect(JSON.stringify(entries)).not.toContain(FP);
  });

  it("IMP-10@PoC FR 10: a load that fails writes no audit entry and no version", async () => {
    const m = memory();
    entries.length = 0;
    await load(m, file(), file({ key: "synthetic-bad", version: 2 })).catch(() => undefined);
    expect(entries).toEqual([]);
    expect(m.rows()).toEqual([]);
  });

  it("IMP-10@PoC FR 10: a failing audit write rolls the load back, so a version never exists without its entry", async () => {
    const m = memory();
    const failing = { recordPlatform: async () => Promise.reject(new Error("audit down")) };
    await expect(loadLibrary({ store: m.store, audit: failing }, [file()])).rejects.toThrow("audit down");
    expect(m.rows()).toEqual([]);
  });
});
