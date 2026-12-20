import {
  ATTRIBUTE_RULES,
  firedDetectors,
  looksPersonal,
  type DetectorName,
} from "../../src/platform/telemetry/redaction.ts";

/**
 * The weekly scan of the server's JSON log lines for personal data (CICD-07@cloud FR 7, ARC-09@cloud FR 6). The lines are
 * run through the detectors of the exporter filter (`redaction.ts`, one list for both); a finding is the path of the field
 * and the name of the detector, never the value. A key that is not a plain name (an email used as a key) is reported as
 * `_key_`, so even the field name cannot carry the value.
 */
export interface Finding {
  readonly field: string;
  readonly detector: DetectorName;
}

/** At most this many findings are reported: a flood is one problem, not forty letters' worth of lines. */
export const MAX_FINDINGS = 20;
const MAX_LINE = 256 * 1024;
const MAX_DEPTH = 6;
/** The exporter's own time and ids have a known shape (ISO time, 32 and 16 hex digits): their digits are not data. */
const SKIPPED_TOP_LEVEL = new Set(["time", "trace_id", "span_id"]);
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,47}$/;

const segment = (key: string) => (KEY_RE.test(key) && !looksPersonal(key) ? key : "_key_");

/** A closed grammar of the allow-list (a version) is judged without its numeric core, as the filter does. */
function judged(key: string, value: string): string {
  const rule = Object.hasOwn(ATTRIBUTE_RULES, key) ? ATTRIBUTE_RULES[key] : undefined;
  return rule?.kind === "string" && rule.closed ? value.replace(/^[0-9]+\.[0-9]+\.[0-9]+/, "") : value;
}

function* leaves(
  value: unknown,
  path: string,
  key: string,
  depth: number,
): Generator<[string, string, string]> {
  if (typeof value === "string" || typeof value === "number") yield [path, key, String(value)];
  else if (Array.isArray(value))
    for (const item of value)
      yield* depth >= MAX_DEPTH
        ? [[path + "[]", key, JSON.stringify(item)] as [string, string, string]]
        : leaves(item, path + "[]", key, depth + 1);
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      const seg = segment(k);
      const next = path ? `${path}.${seg}` : seg;
      yield* depth >= MAX_DEPTH
        ? [[next, k, JSON.stringify(v)] as [string, string, string]]
        : leaves(v, next, k, depth + 1);
    }
}

/** Feeds lines one by one (the CLI streams stdin); `findings` holds the distinct (field, detector) pairs in order of appearance. */
export function logScanner(): { add(raw: string): void; readonly findings: Finding[] } {
  const seen = new Set<string>();
  const findings: Finding[] = [];
  return {
    findings,
    add(raw) {
      if (raw.length > MAX_LINE || findings.length >= MAX_FINDINGS) return;
      let record: unknown;
      try {
        record = JSON.parse(raw);
      } catch {
        return;
      }
      if (!record || typeof record !== "object" || Array.isArray(record)) return;
      for (const [field, key, text] of leaves(record, "", "", 0)) {
        const value = judged(key, text);
        if (SKIPPED_TOP_LEVEL.has(field) && /^([0-9T:.Z+-]+|[0-9a-f]{16,32})$/.test(value)) continue;
        for (const detector of firedDetectors(value)) {
          const id = `${field}\0${detector}`;
          if (seen.has(id) || findings.length >= MAX_FINDINGS) continue;
          seen.add(id);
          findings.push({ field, detector });
        }
      }
    },
  };
}

/** The findings of a set of lines; lines that are not JSON objects are skipped. */
export function scanLogLines(lines: Iterable<string>): Finding[] {
  const scanner = logScanner();
  for (const line of lines) scanner.add(line);
  return scanner.findings;
}
