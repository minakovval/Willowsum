/** CI gate for module boundaries (ARC-01) and the evaluator folder rule: pnpm --filter @willowsum/api check:modules */
import { fileURLToPath } from "node:url";
import { checkModules } from "./lib/check.ts";
import { runEvaluatorCheck } from "./lib/evaluator-scenarios.ts";

const apiDir = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const problems = await checkModules(apiDir, repoRoot);
if (problems.length > 0) console.error(`Module rules violated (ARC-01):\n  ${problems.join("\n  ")}`);
// The evaluator's scenario folder (owner decision 2026-12-04): a code PR never changes it.
const evaluator = runEvaluatorCheck(repoRoot, process.env);
if (evaluator.note) console.log(evaluator.note);
if (evaluator.problems.length > 0)
  console.error(`Evaluator folder rule violated:\n  ${evaluator.problems.join("\n  ")}`);
if (problems.length > 0 || evaluator.problems.length > 0) process.exit(1);
console.log("Module rules: ok");
