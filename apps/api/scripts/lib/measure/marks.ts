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
  if (previousStatement !== undefined && previousStatement !== null && !names.has(String(previousStatement)))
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
  const named: string[] = [];
  const files: CorpusFile[] = [];
  let unnamed = 0;
  for (const name of [...stems].sort()) {
    let truth: unknown;
    let problems: string[];
    if (!names.has(name)) problems = ["the statement file is missing"];
    else if (!all.includes(`${name}${SUFFIX}`)) problems = [`missing ${SUFFIX}`];
    else {
      try {
        truth = JSON.parse(readFileSync(join(dir, `${name}${SUFFIX}`), "utf8"));
        problems = markProblems(truth, names);
      } catch {
        problems = [`${SUFFIX} does not read as JSON`];
      }
    }
    if (problems.length === 0) files.push({ ...(truth as CorpusFile), file: name });
    else if (object(truth) && truth.group === "new-held-out") unnamed++;
    else named.push(...problems.map((p) => `${name}: ${p}`));
  }
  return { named, unnamed, files };
}

/** The lines of a red check; empty when every file is marked. */
export const checkLines = ({ named, unnamed }: CorpusCheck): string[] => [
  ...named,
  ...(unnamed > 0 ? [`new-held-out: ${unnamed} file(s) with incomplete marks`] : []),
];
