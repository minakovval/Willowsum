import { spawnSync } from "node:child_process";

/**
 * The evaluator's scenario folder (wave-4 row 4; owner decision 2026-12-04, item 2 а): the evaluator agent writes
 * it, code authors never read or change it (AGENTS.md, «Evaluator»). A PR that changes the folder changes nothing
 * else, so a code PR that touches it fails `check:modules` in CI.
 */
export const EVALUATOR_DIR = "evaluator/";

/** Base and head of the PR, set by the `api` job of pr-checks.yml from the pull_request event. */
export type EvaluatorEnv = {
  WS_EVALUATOR_DIFF_BASE?: string;
  WS_EVALUATOR_DIFF_HEAD?: string;
  GITHUB_ACTIONS?: string;
};

/**
 * The folder's rules (who writes it, who must not read it) are a rule file like AGENTS.md, not a scenario: a PR
 * may change them with code, and such a PR needs the owner's decision (`owner-decision`, tools/pr-rules/lib/paths.mjs).
 */
export const EVALUATOR_RULES_FILE = `${EVALUATOR_DIR}README.md`;

// A checkout on a case-insensitive file system (macOS, Windows) puts `Evaluator/x` into `evaluator/`: compare without case.
const inFolder = (file: string) =>
  file.toLowerCase().startsWith(EVALUATOR_DIR) && file !== EVALUATOR_RULES_FILE;

/** `null` is a file list that could not be read: fail closed. */
export function evaluatorScenarioProblems(files: readonly string[] | null): string[] {
  if (files === null || files.length === 0)
    return [
      `${EVALUATOR_DIR}: the PR's changed files could not be read; the evaluator folder rule fails closed`,
    ];
  const inside = files.filter(inFolder);
  const outside = files.filter((f) => !inFolder(f));
  if (inside.length === 0 || outside.length === 0) return [];
  const list = (xs: string[]) =>
    xs.slice(0, 10).join(", ") + (xs.length > 10 ? `, … (${xs.length} in all)` : "");
  return [
    `${EVALUATOR_DIR}: a PR that changes the evaluator's scenarios changes nothing else (AGENTS.md, «Evaluator»); ` +
      `scenario files: ${list(inside)}; other files: ${list(outside)}`,
  ];
}

const REV = /^[0-9A-Za-z][0-9A-Za-z._/^~-]*$/;

/**
 * Files the PR changes: from the merge base of `base` and `head` to `head` (three dots), so later commits on the
 * base branch never count. Renames are split into both paths. `null` when git cannot produce the list.
 */
export function readPrChangedFiles(repoRoot: string, base: string, head: string): string[] | null {
  if (!REV.test(base) || !REV.test(head)) return null;
  const res = spawnSync("git", ["diff", "--no-renames", "--name-only", "-z", `${base}...${head}`, "--"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error || res.status !== 0 || typeof res.stdout !== "string") return null;
  return res.stdout.split("\0").filter((f) => f.length > 0);
}

/**
 * The check as `check:modules` runs it. In CI the base must be given (fail closed); a local run without it is
 * skipped with a note, since a working branch has no PR yet.
 */
export function runEvaluatorCheck(
  repoRoot: string,
  env: EvaluatorEnv,
): { problems: string[]; note?: string } {
  const base = env.WS_EVALUATOR_DIFF_BASE?.trim();
  if (!base) {
    if (env.GITHUB_ACTIONS === "true")
      return {
        problems: [
          `${EVALUATOR_DIR}: WS_EVALUATOR_DIFF_BASE is not set in CI; the evaluator folder rule fails closed`,
        ],
      };
    return {
      problems: [],
      note: "Evaluator folder rule: skipped (no WS_EVALUATOR_DIFF_BASE; set it to check a branch)",
    };
  }
  const head = env.WS_EVALUATOR_DIFF_HEAD?.trim() || "HEAD";
  return { problems: evaluatorScenarioProblems(readPrChangedFiles(repoRoot, base, head)) };
}
