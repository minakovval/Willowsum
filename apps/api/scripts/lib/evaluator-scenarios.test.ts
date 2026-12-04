import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeTestTmpDir, removeTestTmpDir } from "../../test/tmp-dir.ts";
import {
  EVALUATOR_DIR,
  EVALUATOR_RULES_FILE,
  evaluatorScenarioProblems,
  readPrChangedFiles,
  runEvaluatorCheck,
} from "./evaluator-scenarios.ts";

// The evaluator's scenario folder (wave-4 row 4; owner decision 2026-12-04, item 2 а): a PR that changes the folder
// changes nothing else, so a code PR can never touch the evaluator's scenarios.

describe("evaluator scenario folder rule", () => {
  it("a code PR that also changes the scenario folder fails", () => {
    const problems = evaluatorScenarioProblems([
      "apps/web/src/screens/login.tsx",
      `${EVALUATOR_DIR}login.spec.ts`,
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${EVALUATOR_DIR}login.spec.ts`);
    expect(problems[0]).toContain("apps/web/src/screens/login.tsx");
  });

  it("a PR that changes only the scenario folder passes", () => {
    expect(
      evaluatorScenarioProblems([`${EVALUATOR_DIR}one.spec.ts`, `${EVALUATOR_DIR}journeys/login.spec.ts`]),
    ).toEqual([]);
  });

  it("a PR that does not touch the scenario folder passes", () => {
    expect(evaluatorScenarioProblems(["apps/api/src/main.ts", "infra/local/compose.yaml"])).toEqual([]);
  });

  it("a documentation-only change next to the folder still counts as outside it", () => {
    expect(evaluatorScenarioProblems([`${EVALUATOR_DIR}a.spec.ts`, "AGENTS.md"])).toHaveLength(1);
  });

  it("a path that only starts like the folder name is not inside it", () => {
    const lookalike = `${EVALUATOR_DIR.replace(/\/$/, "")}-notes/x.md`;
    expect(evaluatorScenarioProblems([`${EVALUATOR_DIR}a.spec.ts`, lookalike])).toHaveLength(1);
  });

  it("the folder's rules file is not a scenario: it may change with code (it needs the owner's decision)", () => {
    expect(evaluatorScenarioProblems([EVALUATOR_RULES_FILE, "apps/api/scripts/check-modules.ts"])).toEqual(
      [],
    );
    expect(
      evaluatorScenarioProblems([EVALUATOR_RULES_FILE, `${EVALUATOR_DIR}a.spec.ts`, "AGENTS.md"]),
    ).toHaveLength(1);
  });

  it("a scenario README deeper in the folder is still a scenario file", () => {
    expect(evaluatorScenarioProblems([`${EVALUATOR_DIR}journeys/README.md`, "AGENTS.md"])).toHaveLength(1);
  });

  it("fails closed on an unreadable file list", () => {
    expect(evaluatorScenarioProblems(null)).toHaveLength(1);
  });

  it("fails closed on an empty file list", () => {
    expect(evaluatorScenarioProblems([])).toHaveLength(1);
  });
  it("a folder name in another letter case is the same folder", () => {
    expect(evaluatorScenarioProblems(["Evaluator/a.spec.ts", "apps/api/src/main.ts"])).toHaveLength(1);
    expect(evaluatorScenarioProblems(["EVALUATOR/README.md", "apps/api/src/main.ts"])).toHaveLength(1);
  });
});

describe("the PR's changed files from git", () => {
  let repo = "";
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  };

  beforeEach(() => {
    repo = makeTestTmpDir("evaluator-git");
    git("init", "-q", "-b", "main");
    write("apps/web/a.ts", "export {};\n");
    write(`${EVALUATOR_DIR}login.spec.ts`, "// scenario\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
  });
  afterEach(() => removeTestTmpDir(repo));

  function branch(
    files: Record<string, string>,
    renames: [string, string][] = [],
  ): { base: string; head: string } {
    const base = git("rev-parse", "HEAD");
    git("checkout", "-q", "-b", `pr-${Math.random().toString(36).slice(2)}`);
    for (const [from, to] of renames) git("mv", from, to);
    for (const [file, text] of Object.entries(files)) write(file, text);
    git("add", "-A");
    git("commit", "-q", "-m", "pr");
    return { base, head: git("rev-parse", "HEAD") };
  }

  it("a code PR touching the folder fails through the git file list", () => {
    const { base, head } = branch({
      "apps/web/a.ts": "export const x = 1;\n",
      [`${EVALUATOR_DIR}s.spec.ts`]: "x\n",
    });
    const result = runEvaluatorCheck(repo, { WS_EVALUATOR_DIFF_BASE: base, WS_EVALUATOR_DIFF_HEAD: head });
    expect(result.problems).toHaveLength(1);
  });

  it("a PR that only changes the folder passes through the git file list", () => {
    const { base, head } = branch({ [`${EVALUATOR_DIR}s.spec.ts`]: "x\n" });
    const result = runEvaluatorCheck(repo, { WS_EVALUATOR_DIFF_BASE: base, WS_EVALUATOR_DIFF_HEAD: head });
    expect(result.problems).toEqual([]);
  });

  it("moving a scenario file out of the folder counts both paths", () => {
    const { base, head } = branch({}, [[`${EVALUATOR_DIR}login.spec.ts`, "apps/web/login.spec.ts"]]);
    expect(readPrChangedFiles(repo, base, head)?.sort()).toEqual([
      "apps/web/login.spec.ts",
      `${EVALUATOR_DIR}login.spec.ts`,
    ]);
    const result = runEvaluatorCheck(repo, { WS_EVALUATOR_DIFF_BASE: base, WS_EVALUATOR_DIFF_HEAD: head });
    expect(result.problems).toHaveLength(1);
  });

  it("counts only the PR's own commits, not later commits on the base branch", () => {
    const { base, head } = branch({ [`${EVALUATOR_DIR}s.spec.ts`]: "x\n" });
    git("checkout", "-q", "main");
    write("apps/web/a.ts", "export const later = 1;\n");
    git("commit", "-q", "-am", "later main");
    const newBase = git("rev-parse", "HEAD");
    expect(base).not.toBe(newBase);
    const result = runEvaluatorCheck(repo, { WS_EVALUATOR_DIFF_BASE: newBase, WS_EVALUATOR_DIFF_HEAD: head });
    expect(result.problems).toEqual([]);
  });

  it("fails closed when the base commit cannot be read", () => {
    const result = runEvaluatorCheck(repo, {
      WS_EVALUATOR_DIFF_BASE: "0123456789abcdef0123456789abcdef01234567",
      WS_EVALUATOR_DIFF_HEAD: "HEAD",
    });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatch(/could not be read/);
  });

  it("fails closed in CI when no base commit is given", () => {
    const result = runEvaluatorCheck(repo, { GITHUB_ACTIONS: "true" });
    expect(result.problems).toHaveLength(1);
  });

  it("is skipped with a note outside CI when no base commit is given", () => {
    const result = runEvaluatorCheck(repo, {});
    expect(result.problems).toEqual([]);
    expect(result.note).toMatch(/skipped/);
  });

  it("fails closed on a base value that git could read as an option", () => {
    const result = runEvaluatorCheck(repo, {
      WS_EVALUATOR_DIFF_BASE: "--output=x",
      WS_EVALUATOR_DIFF_HEAD: "HEAD",
    });
    expect(result.problems).toHaveLength(1);
  });
});
