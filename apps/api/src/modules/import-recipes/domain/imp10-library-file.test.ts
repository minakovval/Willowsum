import { describe, expect, it } from "vitest";
import { canonicalJson, checkLibraryFileShape, isCalendarDate } from "./library.ts";

const FP = `fp1:${"a".repeat(64)}`;
const FILE = {
  key: "synthetic.a",
  version: 1,
  status: "published",
  name: "Synthetic bank, CSV",
  institution: "Synthetic Bank",
  country: "UA",
  fingerprint: FP,
  validFrom: "2026-01-01",
  validTo: "2026-12-31",
  autoApply: false,
  note: "",
  recipe: { schemaVersion: 1 },
};
const omit = (...keys: string[]) =>
  Object.fromEntries(Object.entries(FILE).filter(([k]) => !keys.includes(k)));
const errors = (input: unknown) => {
  const r = checkLibraryFileShape(input);
  return r.ok ? [] : r.errors.map((e) => `${e.code} ${e.path}`);
};

describe("IMP-10@PoC FR 4, FR 6: the template file", () => {
  it("IMP-10@PoC FR 4: a note with a control character or a lone surrogate is refused", () => {
    expect(errors({ ...FILE, note: "line\u0000break" })).toEqual(["INVALID_VALUE note"]);
    expect(errors({ ...FILE, note: "bad\ud800" })).toEqual(["INVALID_VALUE note"]);
  });

  it("IMP-10@PoC FR 4: a file with the key, name, institution, country, recipe, fingerprint, range, auto-apply flag and note is accepted", () => {
    const r = checkLibraryFileShape(FILE);
    expect(r.ok).toBe(true);
    expect(r.ok && r.file).toMatchObject({
      key: "synthetic.a",
      withdrawn: false,
      validTo: "2026-12-31",
    });
    // The end of the range is optional (an open range); the note too.
    const open = omit("validTo", "note");
    expect(checkLibraryFileShape(open)).toMatchObject({ ok: true, file: { validTo: null, note: "" } });
  });

  it("IMP-10@PoC FR 4: the key is 3–64 characters of Latin lower case, digits, «_», «.» and «-»", () => {
    for (const key of ["ab", "a".repeat(65), "Mono", "mono bank", "моно", "mono/1", "mono\n"])
      expect(errors({ ...FILE, key }), key).toEqual(["INVALID_KEY key"]);
    for (const key of ["abc", "a".repeat(64), "mono_1.v-2", "123"])
      expect(errors({ ...FILE, key }), key).toEqual([]);
  });

  it("IMP-10@PoC FR 6: a file without a fingerprint, or with a wrong one, is refused with the field's path", () => {
    expect(errors(omit("fingerprint"))).toEqual(["REQUIRED fingerprint"]);
    expect(errors({ ...FILE, fingerprint: null })).toEqual(["REQUIRED fingerprint"]);
    for (const fingerprint of ["", "fp1:abc", `fp2:${"a".repeat(64)}`, `fp1:${"A".repeat(64)}`, 5])
      expect(errors({ ...FILE, fingerprint })).toEqual(["INVALID_VALUE fingerprint"]);
  });

  it("IMP-10@PoC FR 6: a wrong date range is refused (not a date, not a calendar day, the end before the start)", () => {
    expect(errors({ ...FILE, validFrom: "2026-13-01" })).toEqual(["INVALID_RANGE validFrom"]);
    expect(errors({ ...FILE, validFrom: "2026-02-30" })).toEqual(["INVALID_RANGE validFrom"]);
    expect(errors({ ...FILE, validTo: "31.12.2026" })).toEqual(["INVALID_RANGE validTo"]);
    expect(errors({ ...FILE, validFrom: "2026-06-02", validTo: "2026-06-01" })).toEqual([
      "INVALID_RANGE validTo",
    ]);
    expect(errors({ ...FILE, validFrom: "2026-06-01", validTo: "2026-06-01" })).toEqual([]);
    expect(isCalendarDate("2024-02-29")).toBe(true);
    expect(isCalendarDate("2026-02-29")).toBe(false);
  });

  it("IMP-10@PoC FR 3: auto-apply is the file's own flag — true and false are accepted, a missing or non-boolean one is refused", () => {
    expect(errors({ ...FILE, autoApply: true })).toEqual([]);
    expect(errors({ ...FILE, autoApply: "yes" })).toEqual(["INVALID_VALUE autoApply"]);
    expect(errors(omit("autoApply"))).toEqual(["REQUIRED autoApply"]);
  });

  it("IMP-10@PoC FR 4: unknown fields, a bad state, a draft marked withdrawn, control characters and a non-object recipe are refused", () => {
    expect(errors({ ...FILE, extra: 1 })).toEqual(["UNKNOWN_FIELD extra"]);
    expect(errors({ ...FILE, status: "retired" })).toEqual(["INVALID_VALUE status"]);
    expect(errors({ ...FILE, status: "draft", withdrawn: true })).toEqual(["INVALID_VALUE withdrawn"]);
    expect(errors({ ...FILE, name: "a\u0000b" })).toEqual(["INVALID_VALUE name"]);
    expect(errors({ ...FILE, institution: " padded " })).toEqual(["INVALID_VALUE institution"]);
    expect(errors({ ...FILE, country: "ua" })).toEqual(["INVALID_VALUE country"]);
    expect(errors({ ...FILE, version: 0 })).toEqual(["INVALID_VALUE version"]);
    expect(errors({ ...FILE, recipe: [] })).toEqual(["INVALID_VALUE recipe"]);
    expect(errors([])).toEqual(["NOT_AN_OBJECT "]);
  });

  it("IMP-10@PoC FR 3: the canonical content ignores key order and formatting, never a value", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null } })).toBe(
      canonicalJson({ a: { c: null, d: [1, { y: 2, z: 1 }] }, b: 1 }),
    );
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: 2 }));
  });
});
