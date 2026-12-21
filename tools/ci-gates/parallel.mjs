// Runs several commands at the same time on one CI runner (CICD-02): the integration shards (integration-shards.mjs)
// and the two e2e lanes (apps/web/e2e/run.mjs). GitHub runs at most 20 jobs of the account at once, so a runner whose
// one process waits on one core is wasted. Fail closed: every task runs to its end (a failure in one still reports
// the others), and the result is a success only when every task exited with 0.
import { spawn } from 'node:child_process';

/**
 * @typedef {{ name: string, command: string, args: string[], env?: Record<string, string>, cwd?: string }} Task
 * @typedef {{ name: string, ok: boolean, detail: string, seconds: number }} Result
 */

/** Passes a stream on line by line, each line marked with its task; `::error …` commands of GitHub stay as they are. */
function forward(stream, name, write) {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    for (const l of lines) write(mark(name, l));
  });
  stream.on('end', () => {
    if (rest) write(mark(name, rest));
  });
}
const mark = (name, line) => (line.startsWith('::') ? `${line}\n` : `[${name}] ${line}\n`);

/** @param {Task} task @returns {Promise<Result>} */
function runTask(task, write) {
  const from = Date.now();
  return new Promise((resolve) => {
    const done = (ok, detail) => resolve({ name: task.name, ok, detail, seconds: Math.round((Date.now() - from) / 1000) });
    const child = spawn(task.command, task.args, {
      cwd: task.cwd,
      env: { ...process.env, ...task.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    forward(child.stdout, task.name, write);
    forward(child.stderr, task.name, write);
    child.once('error', (error) => done(false, error.message));
    // `close`, not `exit`: the last lines of the output are written before the summary.
    child.once('close', (code, signal) => done(code === 0, signal ? `signal ${signal}` : `exit ${code}`));
  });
}

/**
 * Runs every task at once and prints a summary. True only when there is a task and all of them exited with 0.
 * @param {Task[]} tasks
 * @param {(text: string) => void} [write]
 */
export async function runParallel(tasks, write = (t) => process.stdout.write(t)) {
  if (tasks.length === 0) {
    write('::error::nothing to run\n');
    return false;
  }
  const results = await Promise.all(tasks.map((t) => runTask(t, write)));
  for (const r of results) write(`${r.ok ? 'passed' : 'FAILED'}: ${r.name} (${r.detail}, ${r.seconds} s)\n`);
  const failed = results.filter((r) => !r.ok);
  if (failed.length) write(`::error::failed: ${failed.map((r) => r.name).join(', ')}\n`);
  return failed.length === 0;
}
