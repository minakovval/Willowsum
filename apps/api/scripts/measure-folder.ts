/**
 * Every engine of `lib/measure/engines.ts` on a folder in the corpus's form (each file beside its
 * `<file>.expected.json`): totals by group, region and type, both rates of ENG-12@engine FR 10 and the upper bounds of
 * the silent errors. No file name, bank format or error text is printed and nothing is written.
 * `node apps/api/scripts/measure-folder.ts <folder>` — exit 0 when the measure ran.
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FolderError, measureFolder } from "./lib/measure/folder.ts";

const [dir] = process.argv.slice(2);
if (!dir) {
  process.stderr.write("usage: node apps/api/scripts/measure-folder.ts <folder>\n");
  process.exit(2);
}
/** The commit of the code that measures; nothing where there is no git. */
function codeLine(): string[] {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dirname(fileURLToPath(import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return [`code: ${sha.trim()}`];
  } catch {
    return [];
  }
}

// An error or a warning outside the awaited work would be printed by Node with its text.
const stopped = (): never => {
  process.stderr.write("the measure stopped on an error outside its files (no text is printed)\n");
  process.exit(1);
};
process.on("uncaughtException", stopped);
process.on("unhandledRejection", stopped);
process.removeAllListeners("warning");

try {
  process.stdout.write([...codeLine(), ...(await measureFolder(resolve(dir)))].join("\n") + "\n");
} catch (error) {
  process.stderr.write(
    error instanceof FolderError
      ? "the measure did not run: the folder needs at least one file, each beside its `.expected.json` with complete " +
          "marks, and every entry must be readable (no names or error text are printed)\n"
      : "the measure stopped: the marks of the folder are complete, but an engine or the measure failed, as on a code " +
          "of the engine it does not know (no names or error text are printed)\n",
  );
  process.exit(1);
}
process.exitCode = 0;
