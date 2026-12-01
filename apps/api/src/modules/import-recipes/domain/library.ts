import { unsafeText } from "./recipe.ts";

/**
 * A template file of the library (IMP-10@PoC FR 2, FR 4, FR 5, FR 6): the product team's bank template as a JSON file in
 * the repository. This is the file's own shape, checked without the recipe (the module's `validateRecipe` checks that):
 * every problem is a code with the path of its field, never the value (the file may carry a bank's layout, never data).
 */
export const LIBRARY_KEY = /^[a-z0-9_.-]{3,64}$/;
export const LIBRARY_STATUSES = ["draft", "published"] as const;
export type LibraryStatus = (typeof LIBRARY_STATUSES)[number];
export const LIBRARY_NAME_MAX = 120;
export const LIBRARY_NOTE_MAX = 500;

export type LibraryFileErrorCode =
  | "NOT_AN_OBJECT"
  | "UNKNOWN_FIELD"
  | "REQUIRED"
  | "INVALID_KEY"
  | "INVALID_VALUE"
  | "INVALID_RANGE"
  | "RECIPE_INVALID"
  | "FINGERPRINT_MISMATCH";

export interface LibraryFileError {
  readonly code: LibraryFileErrorCode;
  /** The field: `fingerprint`, `validTo`, `recipe.columns[2].role`. */
  readonly path: string;
}

/** The recipe is checked by the caller: here it is any object. */
export interface LibraryFile {
  readonly key: string;
  readonly version: number;
  readonly status: LibraryStatus;
  /** FR 5: «виведено з обігу» — the version is not matched any more. */
  readonly withdrawn: boolean;
  readonly name: string;
  readonly institution: string;
  readonly country: string;
  readonly fingerprint: string;
  /** Inclusive, `YYYY-MM-DD`. */
  readonly validFrom: string;
  readonly validTo: string | null;
  /** Set by the file (default off); wave 2 row 55 turns it on for the four family banks. */
  readonly autoApply: boolean;
  readonly note: string;
  readonly recipe: Readonly<Record<string, unknown>>;
}

/** The field names of the file, to show a person (the AC names «Відбиток»). */
export const LIBRARY_FIELD_LABELS: Readonly<Record<string, string>> = {
  key: "Ключ",
  version: "Версія",
  status: "Стан",
  withdrawn: "Виведено з обігу",
  name: "Назва",
  institution: "Установа",
  country: "Країна",
  fingerprint: "Відбиток",
  validFrom: "Діапазон дат: з",
  validTo: "Діапазон дат: по",
  autoApply: "Автозастосування",
  note: "Примітка",
  recipe: "Рецепт",
};

const FIELDS = Object.keys(LIBRARY_FIELD_LABELS);
const REQUIRED = [
  "key",
  "version",
  "status",
  "name",
  "institution",
  "country",
  "fingerprint",
  "validFrom",
  "autoApply",
  "recipe",
];
const FINGERPRINT = /^fp1:[0-9a-f]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day, `YYYY-MM-DD`. */
export function isCalendarDate(text: string): boolean {
  if (!DATE.test(text)) return false;
  const d = new Date(`${text}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const text = (v: unknown, max: number): boolean =>
  typeof v === "string" && v.length >= 1 && v.length <= max && !unsafeText(v) && v.trim() === v;

export function checkLibraryFileShape(
  input: unknown,
):
  | { readonly ok: true; readonly file: LibraryFile }
  | { readonly ok: false; readonly errors: LibraryFileError[] } {
  if (!isObject(input)) return { ok: false, errors: [{ code: "NOT_AN_OBJECT", path: "" }] };
  const errors: LibraryFileError[] = [];
  for (const k of Object.keys(input))
    if (!FIELDS.includes(k)) errors.push({ code: "UNKNOWN_FIELD", path: k });
  for (const k of REQUIRED)
    if (input[k] === undefined || input[k] === null) errors.push({ code: "REQUIRED", path: k });
  const bad = (path: string, code: LibraryFileErrorCode = "INVALID_VALUE") => errors.push({ code, path });
  const has = (k: string) => input[k] !== undefined && input[k] !== null;

  if (has("key") && !(typeof input.key === "string" && LIBRARY_KEY.test(input.key)))
    bad("key", "INVALID_KEY");
  if (has("version") && !(Number.isInteger(input.version) && (input.version as number) >= 1)) bad("version");
  if (has("status") && !(LIBRARY_STATUSES as readonly unknown[]).includes(input.status)) bad("status");
  if (input.withdrawn !== undefined && typeof input.withdrawn !== "boolean") bad("withdrawn");
  if (has("name") && !text(input.name, LIBRARY_NAME_MAX)) bad("name");
  if (has("institution") && !text(input.institution, LIBRARY_NAME_MAX)) bad("institution");
  if (has("country") && !(typeof input.country === "string" && /^[A-Z]{2}$/.test(input.country)))
    bad("country");
  if (has("fingerprint") && !(typeof input.fingerprint === "string" && FINGERPRINT.test(input.fingerprint)))
    bad("fingerprint");
  if (has("validFrom") && !(typeof input.validFrom === "string" && isCalendarDate(input.validFrom)))
    bad("validFrom", "INVALID_RANGE");
  if (has("validTo") && !(typeof input.validTo === "string" && isCalendarDate(input.validTo)))
    bad("validTo", "INVALID_RANGE");
  if (
    typeof input.validFrom === "string" &&
    typeof input.validTo === "string" &&
    isCalendarDate(input.validFrom) &&
    isCalendarDate(input.validTo) &&
    input.validTo < input.validFrom
  )
    bad("validTo", "INVALID_RANGE");
  if (has("autoApply") && typeof input.autoApply !== "boolean") bad("autoApply");
  if (
    input.note !== undefined &&
    !(typeof input.note === "string" && input.note.length <= LIBRARY_NOTE_MAX && !unsafeText(input.note))
  )
    bad("note");
  if (has("recipe") && !isObject(input.recipe)) bad("recipe");
  if (input.withdrawn === true && input.status === "draft") bad("withdrawn");

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    file: {
      key: input.key as string,
      version: input.version as number,
      status: input.status as LibraryStatus,
      withdrawn: input.withdrawn === true,
      name: input.name as string,
      institution: input.institution as string,
      country: input.country as string,
      fingerprint: input.fingerprint as string,
      validFrom: input.validFrom as string,
      validTo: (input.validTo as string | undefined) ?? null,
      autoApply: input.autoApply as boolean,
      note: (input.note as string | undefined) ?? "",
      recipe: input.recipe as Record<string, unknown>,
    },
  };
}

/** The canonical content of a file: sorted keys at every level, so formatting and key order never count as a change. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isObject(value))
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
