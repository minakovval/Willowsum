/**
 * Every engine on a folder in the corpus's form (ENG-12@engine FR 2): totals only. No line names a file or a bank
 * format, and no error is passed on, as it may quote one. Nothing is written.
 */
import { measureEngines, sideBySide } from "./engine-gate.ts";
import { REGISTRY, type Registry } from "./engines.ts";
import { rateText } from "./limits.ts";
import { checkCorpus } from "./marks.ts";
import { reportLines, type RunReport } from "./run.ts";

/** A type is the end of a file's name: any other than these could be a part of the name itself. */
const TYPES: ReadonlySet<string> = new Set(
  "csv tsv txt xls xlsx xml ofx qfx qif sta mt940 pdf json none".split(" "),
);

function nameless(report: RunReport): RunReport {
  const groups = Object.fromEntries(
    Object.entries(report.groups).map(([name, totals]) => [
      name,
      {
        ...totals,
        types: Object.fromEntries(
          Object.entries(totals.types).map(([type, t], i) => [TYPES.has(type) ? type : `other ${i + 1}`, t]),
        ),
      },
    ]),
  );
  return { ...report, groups, files: [] };
}

const silenced = async <T>(work: () => Promise<T>): Promise<T> => {
  // A library's warning may quote what it read.
  const kept = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  Object.assign(console, { log: () => {}, info: () => {}, warn: () => {}, error: () => {} });
  try {
    return await work();
  } finally {
    Object.assign(console, kept);
  }
};

/** The folder cannot be measured: it is not there, is empty, or a file has no complete marks. */
export class FolderError extends Error {}

function requireMarked(dir: string): void {
  let check: ReturnType<typeof checkCorpus>;
  try {
    check = checkCorpus(dir);
  } catch {
    throw new FolderError();
  }
  if (check.files.length === 0 || check.named.length > 0 || check.unnamed > 0) throw new FolderError();
}

export async function measureFolder(dir: string, registry: Registry = REGISTRY): Promise<string[]> {
  requireMarked(dir);
  const reports = await silenced(() => measureEngines(dir, registry));
  const out: string[] = [];
  for (const [name, report] of Object.entries(reports))
    out.push(`Engine «${name}»:`, ...reportLines(nameless(report)), "");
  out.push(...sideBySide(reports), "", "FR 10, over all the files it is about:");
  for (const [name, { rates, agree }] of Object.entries(reports))
    out.push(
      `${name}: status «Перевірено» ${rateText(rates.balance)}; ` +
        `every printed balance check agrees, status may be «Не перевірено» ${rateText(agree)}; ` +
        `right variant first ${rateText(rates.profile)}`,
    );
  return out;
}
