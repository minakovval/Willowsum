import { reject } from "../../domain/index.ts";

/**
 * The parts the book's reader (`file-parsers/application/xlsx.ts`) can take as sheets, named as it looks them up
 * (IMP-01@PoC FR 13, FR 14). It is deliberately not an XML reader: it repeats the reader's own matching — UTF-8 only,
 * comments not skipped, the target's path taken literally («..» and case not resolved), one leading «/» dropped — so
 * what it returns is what the reader opens. Whoever changes the reader's choice of a sheet changes this too.
 */
const WORKBOOK = "xl/workbook.xml";
const RELATIONSHIPS = "xl/_rels/workbook.xml.rels";

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (s: string): string =>
  s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, dec, hex, name) => {
    const code = dec ? Number(dec) : hex ? parseInt(hex, 16) : null;
    if (code !== null) return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    return ENTITIES[name as string] ?? all;
  });

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return m ? unescape(m[1]!) : null;
};

export function sheetTargets(parts: ReadonlyMap<string, Buffer>): string[] {
  const workbook = parts.get(WORKBOOK)?.toString("utf8");
  const rels = parts.get(RELATIONSHIPS)?.toString("utf8");
  if (!workbook || !rels) return [];
  const targets = new Map<string, string | null>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const id = attr(m[1]!, "Id");
    if (id === null) continue;
    // Two relationships of one Id: which one a sheet means is not defined.
    if (targets.has(id)) reject("UNSUPPORTED_FORMAT");
    targets.set(id, attr(m[1]!, "Target"));
  }
  const found: string[] = [];
  for (const m of workbook.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const rid = /\br:id="([^"]*)"/.exec(m[1]!)?.[1];
    const target = rid === undefined ? undefined : targets.get(rid);
    if (target) found.push((target.startsWith("/") ? target : `xl/${target}`).replace(/^\//, ""));
  }
  return found;
}
