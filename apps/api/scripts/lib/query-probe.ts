/**
 * NFR-04@accounts FR 4: counts the SQL statements a process sends and times them. Only the statement text is kept,
 * normalised (no literals); parameter values, results and errors are never read. Loaded with `--import` into the
 * measured API process, where the parent asks for the statements over IPC; tests call `installProbe` directly.
 */
import pg from "pg";
import { normaliseSql, type Statement } from "./perf-report.ts";

export function installProbe(record: (statement: Statement) => void): () => void {
  const prototype = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = prototype.query;
  prototype.query = function (this: unknown, ...args: unknown[]) {
    const first = args[0] as string | { text?: string };
    const text = typeof first === "string" ? first : (first?.text ?? "");
    const started = performance.now();
    const done = () => record({ sql: normaliseSql(text), ms: performance.now() - started });
    const last = args.at(-1);
    if (typeof last === "function") {
      args[args.length - 1] = (...result: unknown[]) => {
        done();
        (last as (...r: unknown[]) => void)(...result);
      };
      return original.apply(this, args);
    }
    const result = original.apply(this, args);
    if (result instanceof Promise) void result.then(done, done);
    return result;
  };
  return () => {
    prototype.query = original;
  };
}

if (process.send && process.env["WS_PERF_PROBE"] === "on") {
  let statements: Statement[] = [];
  installProbe((statement) => statements.push(statement));
  process.on("message", () => {
    process.send!(statements);
    statements = [];
  });
  // The channel must not keep a stopping API process alive.
  process.channel?.unref();
}
