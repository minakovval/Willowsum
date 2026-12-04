import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * IMP-10@PoC FR 3, AC10 (#1124, #1125): the deploy step that loads the template library (scripts/load-import-library.ts)
 * as the stacks that stand for a deployed app run it — `pnpm local:dev` and the end-to-end stack — after the migrations
 * and before the role processes start. Without it the library table is empty: no bank template is matched, and a
 * statement is read by the engine alone (Revolut's REVERTED rows imported, Raiffeisen's «Обороти» row rejected).
 *
 * `env` is a role's environment (WS_DB_*, the module passwords). Resolves with the load's last line (keys, versions and
 * counts only — the script never prints a file's content); rejects when the script cannot start or exits non-zero, with
 * the end of its output, so the stack does not start without its library.
 */
export const LOAD_LIBRARY_SCRIPT = fileURLToPath(new URL("../load-import-library.ts", import.meta.url));

export function loadImportLibrary(
  env: NodeJS.ProcessEnv,
  script = LOAD_LIBRARY_SCRIPT,
  node = process.execPath,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(node, [script], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout!.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr!.on("data", (d: Buffer) => (out += d.toString()));
    child.once("error", (error) =>
      reject(new Error(`The import library load did not start: ${error.message}`)),
    );
    child.once("close", (code) => {
      // After «error» (the process never started) «close» may still come; the first outcome stands.
      const lines = out.trim().split("\n");
      if (code === 0) resolve(lines.at(-1) ?? "");
      else
        reject(new Error(`The import library load failed (exit ${code}):\n${lines.slice(-10).join("\n")}`));
    });
  });
}
