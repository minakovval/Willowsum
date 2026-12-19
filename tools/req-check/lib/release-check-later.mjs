// Створено: 2026-12-18
// `--release <ключ>` (docs/plans/release-dev-rules.md, ПРЛ-13, ПРЛ-14): check 23 (a «Залежить від» entry of a slice
// points at a later release) and check 26 (every step of a UC and every stage of a JRN named in «Сценарії» carries
// the ID of a requirement of this or an earlier release). Pure functions; `loadLaterInput` reads the files.
// Errors have the shape of release-check.mjs: {file, line, criterion, message}.
import fs from 'node:fs';
import path from 'node:path';
import { DIR, SOURCE_LINK_RE, sourceLineOf, stripData } from './release-check.mjs';
import { RELEASE_PLAN_PATH, readReleasePlan } from './release-plan.mjs';

const lineSplit = (t) => t.replace(/\r\n?/g, '\n').split('\n');
const REQ_ID_RE = /(?<![\p{L}\p{N}-])[A-Z][A-Z0-9]*-\d{2,3}[a-z]?(?![\p{L}\p{N}-])/gu;
const UC_RE = /(?<![\p{L}\p{N}-])UC-[A-Z0-9]+-\d+[a-z]?(?![\p{L}\p{N}-])/gu;
const JRN_RE = /(?<![\p{L}\p{N}-])JRN-\d+(?![\p{L}\p{N}-])/gu;
/** Ids that are not requirements even though they look like one. */
const NOT_REQ = /^(?:UC|UJ|S|Q|SCR|JRN-00)-/u;

/** Requirement IDs of a text (without UC-…, UJ-… and the like); a JRN counts as a requirement. */
export const requirementIds = (text) => [...new Set((text.match(REQ_ID_RE) ?? []).filter((id) => !NOT_REQ.test(id)))];

/** The release keys of a plan, or [key] when the plan is missing or lacks the key (the key is then the latest). */
function orderOf(order, key) {
  return order.includes(key) ? order : [...order, key];
}

/**
 * ПРЛ-13: errors of check 23 for the views of release `key`.
 * @param {{views: {rel: string, text: string}[], sources?: Map<string, string>, order: string[], key: string}} input
 */
export function dependencyErrors({ views, sources = new Map(), order, key }) {
  const ord = orderOf(order, key);
  const here = ord.indexOf(key);
  const out = [];
  for (const v of views) {
    const lines = lineSplit(v.text);
    const srcRel = SOURCE_LINK_RE.exec(lines[1] ?? '')?.[1];
    const srcPath = srcRel ? DIR(v.rel) + srcRel : null;
    const srcLines = srcPath && sources.has(srcPath) ? lineSplit(sources.get(srcPath)) : null;
    lines.forEach((l, i) => {
      const m = /^\s*[-*]\s*(?:\[[^\]]*\]\s*)?Залежить від:\s*(.*)$/u.exec(l);
      if (!m) return;
      const n = srcLines ? sourceLineOf(srcLines, lines[i]) : null;
      const where = n ? { file: srcPath, line: n } : { file: v.rel, line: i + 1 };
      for (const dep of stripData(m[1]).matchAll(/([A-Z][A-Z0-9]*-\d{2,3}[a-z]?)@([A-Za-z0-9-]+)/gu)) {
        const at = ord.indexOf(dep[2]);
        if (at < 0) out.push({ ...where, criterion: 23, message: `${dep[0]} — реліз «${dep[2]}» не в плані релізів` });
        else if (at > here) out.push({ ...where, criterion: 23, message: `${dep[0]} — пізніший реліз` });
      }
    });
  }
  return out;
}

/** A UC section of a catalogue: its heading line (1-based), steps `{n, line, text}` and the lines of «Вимоги:». */
function ucSection(text, id) {
  const lines = lineSplit(text);
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${id}(?![\\p{L}\\p{N}-])`, 'u').test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^##\s/.test(l));
  if (end < 0) end = lines.length;
  const steps = [];
  const reqs = [];
  let inMain = false;
  for (let i = start + 1; i < end; i++) {
    const l = lines[i];
    if (/^-\s+\*\*Основний сценарій/u.test(l)) { inMain = true; continue; }
    if (/^-\s+\*\*/u.test(l)) {
      inMain = false;
      if (/^-\s+\*\*Вимоги:?\*\*/u.test(l)) reqs.push(l);
      continue;
    }
    const s = inMain ? /^\s+(\d+)\.\s+(.*)$/u.exec(l) : null;
    if (s) steps.push({ n: Number(s[1]), line: i + 1, text: s[2] });
  }
  return { line: start + 1, steps, reqs: reqs.join('\n') };
}

/** The stages of a JRN source: rows of the table whose header cell is «Етап». */
function jrnStages(text) {
  const lines = lineSplit(text);
  const out = [];
  let inTable = false;
  lines.forEach((l, i) => {
    const t = l.trim();
    if (!t.startsWith('|')) { inTable = false; return; }
    const cells = t.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim());
    if (/^Етап$/iu.test(cells[0])) { inTable = true; return; }
    if (!inTable || cells.every((c) => /^:?-+:?$/.test(c))) return;
    const n = /^(\d+)\./.exec(cells[0]);
    if (n) out.push({ n: Number(n[1]), line: i + 1, text: cells.join(' ') });
  });
  return out;
}

/**
 * ПРЛ-14: errors of check 26. A step (stage) is covered when it names a requirement itself or, as the catalogues
 * state requirements per UC, when the «Вимоги:» line of its UC (the «Залежить від» line of its JRN) does; every
 * requirement ID found must have a slice of this or an earlier release.
 * @param {{views: {rel: string, text: string}[], order: string[], key: string, slices: Map<string, string[]>,
 *   ucFiles: Map<string, string>, jrnFiles: Map<string, string>}} input
 *   `slices`: requirement ID → release keys of its slices; `ucFiles`: rel path → text of a UC catalogue;
 *   `jrnFiles`: JRN id → text of its slice (or source); `jrnRel`: JRN id → rel path of that file
 */
export function scenarioErrors({ views, order, key, slices, ucFiles, jrnFiles, jrnRel = new Map() }) {
  const ord = orderOf(order, key);
  const here = ord.indexOf(key);
  const named = { uc: new Set(), jrn: new Set() };
  for (const v of views) {
    for (const l of lineSplit(v.text)) {
      const m = /^\s*[-*]\s*(?:\[[^\]]*\]\s*)?Сценарії:\s*(.*)$/u.exec(l);
      if (!m) continue;
      for (const id of m[1].match(UC_RE) ?? []) named.uc.add(id);
      for (const id of m[1].match(JRN_RE) ?? []) named.jrn.add(id);
    }
  }
  const out = [];
  /** `null` when the IDs include one of this or an earlier release; else the message. */
  const judge = (text, extra = '') => {
    const ids = requirementIds(`${text}\n${extra}`).filter((id) => slices.has(id));
    if (!ids.length) return 'без вимоги';
    const ok = ids.some((id) => slices.get(id).some((r) => ord.indexOf(r) >= 0 && ord.indexOf(r) <= here));
    return ok ? null : `${ids.join(', ')} — лише пізніший реліз`;
  };
  // A named UC or JRN without its catalogue or source is an error: a moved or missing directory never skips check 26.
  for (const id of [...named.uc].sort()) {
    const catalogue = `docs/ux/use-cases/UC-${id.split('-')[1]}.md`;
    const sec = ucFiles.has(catalogue) ? ucSection(ucFiles.get(catalogue), id) : null;
    if (!sec) { out.push({ file: catalogue, line: 1, criterion: 26, message: `${id}: сценарій не знайдено в каталозі` }); continue; }
    for (const s of sec.steps) {
      const bad = judge(s.text, sec.reqs);
      if (bad) out.push({ file: catalogue, line: s.line, criterion: 26, message: `крок ${s.n} ${bad} (${id})` });
    }
    if (!sec.steps.length) out.push({ file: catalogue, line: sec.line, criterion: 26, message: `${id}: у «Основний сценарій» немає кроків` });
  }
  for (const id of [...named.jrn].sort()) {
    const rel = jrnRel.get(id) ?? `docs/requirements/jrn/${id}.md`;
    const text = jrnFiles.get(id);
    if (text === undefined) { out.push({ file: rel, line: 1, criterion: 26, message: `${id}: шлях не знайдено` }); continue; }
    const deps = lineSplit(text).filter((l) => /Залежить від:/u.test(l)).join('\n');
    const stages = jrnStages(text);
    for (const s of stages) {
      const bad = judge(s.text, deps);
      if (bad) out.push({ file: rel, line: s.line, criterion: 26, message: `етап ${s.n} ${bad} (${id})` });
    }
    if (!stages.length) out.push({ file: rel, line: 1, criterion: 26, message: `${id}: у таблиці «Етап» немає етапів` });
  }
  return out;
}

/**
 * Slices of every requirement under docs/requirements: ID → release keys (`ID.<key>.md`), plus UC and JRN files.
 * A JRN is read from its slice of release `key` or the latest earlier one (untagged rows, this release's
 * «Залежить від»); the source only when it has no such slice.
 */
export function loadLaterInput(root, views, key) {
  const slices = new Map();
  const jrnFiles = new Map();
  const jrnSlices = new Map();
  const jrnRel = new Map();
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && !e.isSymbolicLink()) { walk(p); continue; }
      const m = /^([A-Z][A-Z0-9]*-\d{2,3}[a-z]?)(?:\.([a-z][a-z0-9-]*))?\.md$/.exec(e.name);
      if (!e.isFile() || !m) continue;
      if (!slices.has(m[1])) slices.set(m[1], []);
      if (m[2]) slices.get(m[1]).push(m[2]);
      if (!/^JRN-/.test(m[1])) continue;
      if (m[2]) jrnSlices.set(`${m[1]}.${m[2]}`, p);
      else jrnFiles.set(m[1], fs.readFileSync(p, 'utf8'));
    }
  };
  const req = path.resolve(root, 'docs/requirements');
  if (fs.existsSync(req)) walk(req);
  const ucFiles = new Map();
  const ucDir = path.resolve(root, 'docs/ux/use-cases');
  if (fs.existsSync(ucDir)) {
    for (const f of fs.readdirSync(ucDir)) if (/^UC-[A-Z0-9]+\.md$/.test(f)) ucFiles.set(`docs/ux/use-cases/${f}`, fs.readFileSync(path.join(ucDir, f), 'utf8'));
  }
  const planned = fs.existsSync(path.resolve(root, RELEASE_PLAN_PATH));
  const order = planned ? readReleasePlan(root) : [];
  if (key !== undefined) {
    const ord = orderOf(order, key);
    for (const id of jrnFiles.keys()) {
      const at = ord.slice(0, ord.indexOf(key) + 1).reverse().find((k) => jrnSlices.has(`${id}.${k}`));
      if (!at) continue;
      const p = jrnSlices.get(`${id}.${at}`);
      jrnFiles.set(id, fs.readFileSync(p, 'utf8'));
      jrnRel.set(id, path.relative(root, p).split(path.sep).join('/'));
    }
  }
  return { views, order, slices, ucFiles, jrnFiles, jrnRel };
}

/** Errors of checks 23 and 26 for one release (the call of index.mjs). */
export function laterErrors(root, key, views, sources) {
  const input = { ...loadLaterInput(root, views, key), key };
  return [...dependencyErrors({ ...input, sources }), ...scenarioErrors(input)];
}
