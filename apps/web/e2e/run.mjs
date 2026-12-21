// Starts Playwright for `pnpm test:e2e [spec …]`. With WS_E2E_SECOND_DATABASE_URL (CI: a second PostgreSQL server) the
// specs run in two lanes at the same time, each with a stack of its own (database, API process, preview server):
// - `main`: the project `chromium`;
// - `walkthroughs`: `chromium-acceptance`, then `chromium-load`. They import whole statements and must not share the
//   job worker of the other specs (#1122, #1281): a stack of their own keeps them apart, as running them last does.
// Without the variable: one Playwright run, the projects one after another, every argument passed on.
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runParallel } from "../../../tools/ci-gates/parallel.mjs";

const webDir = fileURLToPath(new URL("..", import.meta.url));
const CONFIG = ["--config", "e2e/playwright.config.ts"];
const LANES = [
  { name: "main", projects: ["chromium"], options: [] },
  // One worker for the lane: `--no-deps` drops the order between the projects, and the load spec runs last (#1281).
  { name: "walkthroughs", projects: ["chromium-acceptance", "chromium-load"], options: ["--workers=1"] },
];

/** Ids of the tests Playwright would run with these arguments. */
export function testIds(report) {
  const ids = [];
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) for (const t of spec.tests) ids.push(`${t.projectName} ${spec.id}`);
    for (const s of suite.suites ?? []) walk(s);
  };
  for (const s of report.suites ?? []) walk(s);
  return ids.sort();
}

function list(args) {
  const r = spawnSync(
    "pnpm",
    ["exec", "playwright", "test", ...CONFIG, "--list", "--reporter=json", ...args],
    {
      cwd: webDir,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    },
  );
  let report;
  try {
    report = JSON.parse(r.stdout);
  } catch {
    throw new Error(`playwright --list failed (${r.status}): ${r.stdout.slice(0, 2000)}${r.stderr}`);
  }
  if (report.errors?.length)
    throw new Error(`playwright --list: ${report.errors.map((e) => e.message).join("\n")}`);
  return testIds(report);
}

/** The lanes that have tests; throws unless together they hold exactly the tests of the single run, each once. */
export function plan(all, lanes) {
  if (all.length === 0) throw new Error("no tests found");
  const split = lanes.flatMap((l) => l.ids).sort();
  if (JSON.stringify(split) !== JSON.stringify([...all].sort()))
    throw new Error(
      `the lanes hold ${split.length} tests, the whole run ${all.length}: every project needs one lane`,
    );
  return lanes.filter((l) => l.ids.length > 0);
}

async function main(args) {
  const second = process.env["WS_E2E_SECOND_DATABASE_URL"];
  if (!second) {
    const r = spawnSync("pnpm", ["exec", "playwright", "test", ...CONFIG, ...args], {
      cwd: webDir,
      stdio: "inherit",
    });
    return r.status ?? 1;
  }
  const urls = [process.env["DATABASE_URL"] ?? "", second];
  if (new URL(urls[0]).host === new URL(second).host)
    throw new Error("the two lanes share a PostgreSQL server");
  const laneArgs = (l) => [...l.projects.map((p) => `--project=${p}`), "--no-deps", ...l.options, ...args];
  const lanes = plan(
    list(args),
    LANES.map((l, i) => ({ ...l, url: urls[i], ids: list([...laneArgs(l), "--pass-with-no-tests"]) })),
  );
  for (const l of lanes) console.log(`lane ${l.name}: ${l.ids.length} tests`);
  const ok = await runParallel(
    lanes.map((l) => ({
      name: l.name,
      command: "pnpm",
      args: [
        "exec",
        "playwright",
        "test",
        ...CONFIG,
        ...laneArgs(l),
        `--output=${webDir}test-results/${l.name}`,
      ],
      cwd: webDir,
      env: {
        DATABASE_URL: l.url,
        // Playwright empties the folders of a run at its start: each lane has its own.
        PLAYWRIGHT_HTML_OUTPUT_DIR: `${webDir}playwright-report/${l.name}`,
      },
    })),
  );
  return ok ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = await main(process.argv.slice(2));
