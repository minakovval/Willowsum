/**
 * The marks every file of the corpus carries (ENG-12@engine FR 1, FR 7, FR 9) and their check. In the control group
 * (new-held-out) a file is never named: the check gives counts only (FR 2).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ACCOUNT_KINDS } from "../../../src/modules/accounts/index.ts";
import type { Truth } from "./judge.ts";

export const GROUPS = [
  "working",
  "old-held-out",
  "new-held-out",
  "from-imports",
  "real-working",
  "real-held-out",
] as const;
export type Group = (typeof GROUPS)[number];

/** The groups whose files may be named one by one (FR 2). */
export const NAMED_GROUPS: ReadonlySet<Group> = new Set(["working", "from-imports"]);

const REAL_GROUPS: ReadonlySet<string> = new Set(["real-working", "real-held-out"]);
/** What the check of an open-source file records: it holds no data of real people. */
export const NO_REAL_PEOPLE = "no-real-people-data";

export type Origin =
  | { readonly kind: "invented" }
  | {
      readonly kind: "open-source";
      readonly url: string;
      readonly licence: string;
      readonly check: { readonly date: string; readonly by: string; readonly result: string };
    };

export interface Conditions {
  readonly account: { readonly kind: string } | null;
  /** The file name of the previous statement of the account, in the same folder. */
  readonly previousStatement: string | null;
  readonly memory: object | null;
  readonly uploadDate: string;
}

export interface CorpusFile extends Truth {
  readonly file: string;
  readonly origin: Origin;
  readonly group: Group;
  readonly conditions: Conditions;
  /** False — the format is not a known one, so the file is out of the balance rate (FR 10); absent — it is known. */
  readonly knownFormat?: boolean;
  readonly country?: string;
  readonly region?: string;
  /** Where one format makes several files; else each file is a format of its own. */
  readonly formatKey?: string;
  readonly encoding?: string;
  readonly opening?: string;
  readonly closing?: string;
}

const SUFFIX = ".expected.json";
const ISO = /^\d{4}-\d{2}-\d{2}$/;
type Json = Record<string, unknown>;
const object = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

function originProblems(origin: unknown): string[] {
  if (!object(origin)) return ["missing origin"];
  if (origin.kind === "invented") return [];
  if (origin.kind !== "open-source") return ["origin.kind is neither invented nor open-source"];
  const out: string[] = [];
  for (const key of ["url", "licence"]) if (!filled(origin[key])) out.push(`missing origin.${key}`);
  const check = origin.check;
  if (!object(check)) return [...out, "missing origin.check"];
  if (!filled(check.date) || !ISO.test(check.date)) out.push("missing origin.check.date");
  if (!filled(check.by)) out.push("missing origin.check.by");
  if (check.result !== NO_REAL_PEOPLE) out.push(`origin.check.result is not ${NO_REAL_PEOPLE}`);
  return out;
}

function conditionProblems(conditions: unknown, rows: unknown, names: ReadonlySet<string>): string[] {
  if (!object(conditions)) return ["missing conditions"];
  const out = ["account", "previousStatement", "memory", "uploadDate"]
    .filter((key) => conditions[key] === undefined)
    .map((key) => `missing conditions.${key}`);
  const { account, previousStatement, memory, uploadDate } = conditions;
  if (
    account !== undefined &&
    account !== null &&
    !(object(account) && (ACCOUNT_KINDS as readonly unknown[]).includes(account.kind))
  )
    out.push("conditions.account is neither null nor an account kind");
  // The value is not printed: it may name a file of the control group.
  if (
    previousStatement !== undefined &&
    previousStatement !== null &&
    !(filled(previousStatement) && names.has(previousStatement))
  )
    out.push("conditions.previousStatement names no file of the set");
  if (memory !== undefined && memory !== null && !object(memory))
    out.push("conditions.memory is neither null nor an object");
  if (uploadDate !== undefined) {
    if (!filled(uploadDate) || !ISO.test(uploadDate)) out.push("conditions.uploadDate is not a date");
    else if (Array.isArray(rows) && rows.some((r) => object(r) && filled(r.date) && r.date > uploadDate))
      out.push("conditions.uploadDate precedes an operation");
  }
  return out;
}

/** What is wrong with the marks of one file's truth. */
export function markProblems(truth: unknown, names: ReadonlySet<string>): string[] {
  if (!object(truth)) return ["the truth is not an object"];
  const { group, origin } = truth;
  const out = [...originProblems(origin), ...conditionProblems(truth.conditions, truth.rows, names)];
  if (!Array.isArray(truth.rows)) out.push("missing rows");
  if (truth.knownFormat !== undefined && typeof truth.knownFormat !== "boolean")
    out.push("knownFormat is neither true nor false");
  if (!(GROUPS as readonly unknown[]).includes(group)) out.push("missing group");
  else if (object(origin) && REAL_GROUPS.has(String(group)) !== (origin.kind === "open-source"))
    out.push("group and origin.kind disagree: real groups are the open-source files");
  return out;
}

export interface CorpusCheck {
  /** One line per problem of a file that may be named: «file: problem». */
  readonly named: readonly string[];
  /** Files of the control group with a problem, never named. */
  readonly unnamed: number;
  readonly files: readonly CorpusFile[];
}

/** Every file of the folder and its marks: a file with no truth of its own is a file without marks. */
export function checkCorpus(dir: string): CorpusCheck {
  const all = readdirSync(dir).sort();
  const names = new Set(all.filter((f) => !f.endsWith(SUFFIX)));
  const stems = new Set([
    ...names,
    ...all.filter((f) => f.endsWith(SUFFIX)).map((f) => f.slice(0, -SUFFIX.length)),
  ]);
  const red: { name: string; group: unknown; problems: string[] }[] = [];
  const files: CorpusFile[] = [];
  for (const name of [...stems].sort()) {
    let truth: unknown;
    let problems: string[];
    if (!all.includes(`${name}${SUFFIX}`)) problems = [`missing ${SUFFIX}`];
    else {
      try {
        truth = JSON.parse(readFileSync(join(dir, `${name}${SUFFIX}`), "utf8"));
        problems = names.has(name) ? markProblems(truth, names) : ["the statement file is missing"];
      } catch {
        problems = [`${SUFFIX} does not read as JSON`];
      }
    }
    if (problems.length === 0) files.push({ ...(truth as CorpusFile), file: name });
    else red.push({ name, group: object(truth) ? truth.group : undefined, problems });
  }
  const control = new Set(files.filter((f) => f.group === "new-held-out").map((f) => f.file));
  for (const { name, group } of red) if (group === "new-held-out") control.add(name);
  // Whose file a name is; a file with no readable group may be of a hidden one.
  const groupOf = new Map<string, unknown>(
    [...red, ...files.map((f) => ({ name: f.file, group: f.group }))].map((f) => [f.name, f.group]),
  );
  // A control file given to a file of another group would reach that file's named result or error.
  // The same for a named group and any hidden one: an error of the engine quoting the previous statement is printed.
  for (const f of files) {
    const previous = f.conditions.previousStatement;
    if (previous === null || control.has(f.file)) continue;
    const hidden = NAMED_GROUPS.has(f.group) && !NAMED_GROUPS.has(groupOf.get(previous) as Group);
    if (control.has(previous) || hidden)
      red.push({
        name: f.file,
        group: f.group,
        problems: ["conditions.previousStatement is of another group"],
      });
  }
  // Beside a control group, a file whose group is not known may be one of it.
  const mayName = (group: unknown): boolean =>
    group !== "new-held-out" && (control.size === 0 || (GROUPS as readonly unknown[]).includes(group));
  return {
    named: red.filter((r) => mayName(r.group)).flatMap((r) => r.problems.map((p) => `${r.name}: ${p}`)),
    unnamed: red.filter((r) => !mayName(r.group)).length,
    files,
  };
}

/** The lines of a red check; empty when every file is marked. */
export const checkLines = ({ named, unnamed }: CorpusCheck): string[] => [
  ...named,
  ...(unnamed > 0 ? [`new-held-out: ${unnamed} file(s) with incomplete marks`] : []),
];
