/**
 * The fixed defects of today's engine (ENG-12@engine FR 15): `import-corpus/fixed-defects.json`. Each has an invented
 * file and, once the new engine exists, a test of the new engine on it; a defect without one makes the check red.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, normalize, sep } from "node:path";

export interface Defect {
  readonly issue: number;
  readonly title: string;
  /** Of `import-corpus/`: a corpus file or an invented fixture under `defects/`. */
  readonly file: string;
  /** Of `apps/api/`: the test file and the whole name of its test; absent until the new engine exists. */
  readonly newEngineTest?: { readonly file: string; readonly name: string };
}

export interface DefectCheck {
  readonly problems: readonly string[];
  /** Defects with no test of the new engine yet. */
  readonly waiting: number;
}

const filled = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const fileIn = (root: string, path: unknown): path is string =>
  filled(path) &&
  !isAbsolute(path) &&
  !normalize(path).startsWith(`..${sep}`) &&
  existsSync(join(root, path)) &&
  statSync(join(root, path)).isFile();

/** The test is declared in the file under that very name, and not skipped. */
function declares(source: string, name: string): boolean {
  const literal = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![.\\w])(?:it|test)\\(\\s*(["'\`])${literal}\\1`).test(source);
}

export function checkDefects(
  list: unknown,
  roots: { readonly corpus: string; readonly api: string },
  newEngine: boolean,
): DefectCheck {
  if (!Array.isArray(list)) return { problems: ["the defect list is not an array"], waiting: 0 };
  const problems: string[] = [];
  const seen = new Set<number>();
  let waiting = 0;
  for (const [i, entry] of list.entries()) {
    const { issue, title, file, newEngineTest } = (entry ?? {}) as Partial<Defect>;
    if (!Number.isInteger(issue) || !filled(title)) {
      problems.push(`defect list, entry ${i + 1}: no issue number or no title`);
      continue;
    }
    const defect = `defect #${issue} «${title}»`;
    if (seen.has(issue!)) problems.push(`${defect}: the issue is listed twice`);
    seen.add(issue!);
    if (!fileIn(roots.corpus, file)) problems.push(`${defect}: its file does not exist`);
    if (newEngineTest === undefined) {
      waiting++;
      if (newEngine) problems.push(`${defect}: no test of the new engine`);
      continue;
    }
    const exists =
      fileIn(roots.api, newEngineTest?.file) &&
      newEngineTest!.file.endsWith(".test.ts") &&
      filled(newEngineTest!.name) &&
      declares(readFileSync(join(roots.api, newEngineTest!.file), "utf8"), newEngineTest!.name);
    if (!exists) problems.push(`${defect}: its test of the new engine does not exist`);
  }
  return { problems, waiting };
}
