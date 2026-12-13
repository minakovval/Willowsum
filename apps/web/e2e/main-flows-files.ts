import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The invented acceptance files of the main-flows release (`tools/synthetic/main-flows.ts`, G20 part 1) and the generator's
 * `truth.json` as the expected numbers of the end-to-end scenarios (G20 part 2). Synthetic data only.
 */
const root = fileURLToPath(new URL("../../..", import.meta.url));

export interface TruthAccount {
  readonly name: string;
  readonly currency: string;
  readonly rows: number;
  readonly sum: string;
}
export interface TruthSheet {
  readonly name: string;
  readonly kind: string;
}
export interface TruthFile {
  readonly path: string;
  readonly shape: string;
  readonly rowCount: number;
  readonly sum: string;
  readonly accounts: readonly TruthAccount[];
  readonly sheets: readonly TruthSheet[];
}
export interface MainFlowsFiles {
  readonly files: readonly TruthFile[];
  /** The bytes of the file `relative` (for example `account-column.csv`). */
  read(relative: string): Buffer;
  /** The generator's entry of the file. */
  entry(relative: string): TruthFile;
  remove(): void;
}

/** The generator's files and `truth.json` in a folder of their own; `remove` drops it. */
export function mainFlowsFiles(): MainFlowsFiles {
  const dir = mkdtempSync(path.join(tmpdir(), "ws-main-flows-"));
  execFileSync(process.execPath, [path.join(root, "tools/synthetic/main-flows.ts"), "--out", dir], {
    stdio: "ignore",
  });
  const truth = JSON.parse(readFileSync(path.join(dir, "truth.json"), "utf8")) as { files: TruthFile[] };
  const entry = (relative: string): TruthFile => truth.files.find((f) => f.path === relative)!;
  return {
    files: truth.files,
    read: (relative) => readFileSync(path.join(dir, relative)),
    entry,
    remove: () => rmSync(dir, { recursive: true, force: true }),
  };
}
