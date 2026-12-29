import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

/**
 * One command of scripts/flags.ts as a child process with a role's environment (WS_DB_*, the module passwords), so a
 * change made from the `pnpm local:dev` prompt is validated and audited by FlagAdmin. The child's output is never
 * echoed: it runs with passwords. Rejects when it cannot start or exits non-zero.
 */
export const FLAGS_SCRIPT = fileURLToPath(new URL("../flags.ts", import.meta.url));

export function runFlags(
  env: NodeJS.ProcessEnv,
  args: readonly string[],
  script = FLAGS_SCRIPT,
): Promise<void> {
  const failed = (why: string) =>
    new Error(
      `Не вдалося змінити перемикач (scripts/flags.ts ${args[0]}: ${why}). Наберіть «engine», щоб побачити стан.`,
    );
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], { env, stdio: "ignore" });
    child.once("error", () => reject(failed("не запустився")));
    child.once("close", (code) => (code === 0 ? resolve() : reject(failed(`код ${code}`))));
  });
}
