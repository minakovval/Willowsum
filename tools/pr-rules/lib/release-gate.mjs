// plan-release §4a (owner, 2026-12-18; answer «а) Нові PR чекають»): a code PR created from the gate's start day whose
// «Рядок плану» names a wave of a release that has not passed «Перед стартом», or whose row 3 PR is not merged, is
// blocked. Open PRs created before the day are not touched. The wave's release is the key after «реліз» or «позначка»
// in the first line of docs/plans/wave-N.md (wave-12 «поза релізом cloud» names none; waves 4–6 have no key).
// `readFile(path)` → text or null: CI reads the BASE ref (a PR must not certify its own release), local the tree.
import { parseStartTable, releasePassed } from '../../req-check/lib/release-start.mjs';
import { bodyLines } from './sp-line.mjs';

/** The day the gate starts (same pattern as DIRECTION_RULES_START). */
export const RELEASE_GATE_START = '2026-12-19T00:00:00Z';

export const gateApplies = (createdAt) => {
  const t = Date.parse(createdAt ?? '');
  return Number.isFinite(t) && t >= Date.parse(RELEASE_GATE_START);
};

const KEY = '([a-z][a-z0-9]*(?:-[a-z0-9]+)*)';
const WAVE_KEY = [new RegExp(`реліз\\s+${KEY}`, 'u'), new RegExp(`позначка\\s+${KEY}`, 'u')];
const PLAN_WAVE = /^[ \t]{0,8}(?:[-*][ \t]{1,4})?(?:\*\*)?Рядок плану:(?:\*\*)?[ \t]{0,4}(?:docs\/plans\/)?wave-(\d{1,2})\.md(?:[ \t]|$)/iu;

/** Code: any changed file outside docs/ and design/. */
const isCode = (name) => !/^(docs|design)\//.test(name);

/** The wave numbers named by the «Рядок плану» lines of a PR body (e.g. `['15']`), without repeats. */
export function bodyWaves(body) {
  return [...new Set(bodyLines(body).flatMap((l) => (l.length <= 300 ? (PLAN_WAVE.exec(l)?.[1] ?? []) : [])))];
}

/** The release key of a wave plan's first line, or null. */
export function waveRelease(waveText) {
  const first = (waveText ?? '').split('\n', 1)[0];
  for (const re of WAVE_KEY) {
    const m = re.exec(first);
    if (m) return m[1];
  }
  return null;
}

const SEE = 'plan-release §4a';

/**
 * Problems of the release gate; `isMerged(n)` → true / false / undefined (unknown: skipped with a notice).
 * `qualityErrors(key)` → the number of errors of `req-check --release <key>` (ПРЛ-16; R4–R6 checks count too, because the
 * caller runs the public entry), or undefined when it cannot be run (skipped with a notice). Row 3 «так» needs 0.
 */
export async function releaseGateProblems({ body, files, createdAt, readFile, isMerged, qualityErrors, notice = console.log }) {
  if (!gateApplies(createdAt) || !files?.some((f) => [f.filename, f.previous_filename].some((n) => n && isCode(n)))) return [];
  const waves = bodyWaves(body);
  const out = [];
  for (const w of waves) {
    const wave = await readFile(`docs/plans/wave-${w}.md`);
    if (wave === null) {
      out.push(`wave-${w}.md does not exist at the base: «Рядок плану» must name a wave plan on main (${SEE}). / Хвилі wave-${w}.md немає в базовій гілці: «Рядок плану» має називати план хвилі з main (${SEE}).`);
      continue;
    }
    const key = waveRelease(wave);
    if (!key) continue;
    const rel = `docs/plans/release-${key}.md`;
    const card = await readFile(rel);
    const { rows, errors } = card === null ? { rows: [], errors: ['no release card'] } : parseStartTable(card);
    if (errors.length || !releasePassed(rows)) {
      const why = errors.length ? errors[0] : `rows ${rows.filter((r) => r.state !== 'так' && r.state !== 'не стосується').map((r) => r.n).join(', ')} are not «так»`;
      out.push(`wave-${w}.md belongs to release ${key}, which has not passed «Перед стартом» in ${rel} (${why}): a code PR of this release waits (${SEE}). / Хвиля wave-${w}.md належить релізу ${key}, який не пройшов «Перед стартом» (${why}): PR з кодом цього релізу чекає (${SEE}).`);
      continue;
    }
    // ПРЛ-16: row 3 is «так» only while `--release <key>` finds 0 errors; the «PR вичищення #N злито» evidence stays below.
    if (rows[2].state === 'так' && qualityErrors) {
      let count;
      try {
        count = await qualityErrors(key);
      } catch (e) {
        out.push(`Release ${key}: \`req-check --release ${key}\` cannot run (${String(e.message).slice(0, 200)}): a code PR of this release waits (${SEE}). / Реліз ${key}: \`req-check --release ${key}\` не запускається: PR з кодом цього релізу чекає (${SEE}).`);
        continue;
      }
      if (count === undefined) notice(`Release ${key}: \`req-check --release ${key}\` was not run here; CI runs it.`);
      else if (!Number.isSafeInteger(count) || count < 0) {
        // Fail closed: anything but a whole count of errors is «cannot run», never «0 errors».
        out.push(`Release ${key}: \`req-check --release ${key}\` gave no error count: a code PR of this release waits (${SEE}). / Реліз ${key}: \`req-check --release ${key}\` не дав кількості помилок: PR з кодом цього релізу чекає (${SEE}).`);
        continue;
      } else if (count > 0) {
        out.push(`Release ${key}: row 3 of «Перед стартом» says «так», but \`req-check --release ${key}\` finds ${count} errors: a code PR of this release waits until they are fixed (${SEE}). / Реліз ${key}: рядок 3 «Перед стартом» «так», але \`req-check --release ${key}\` знаходить помилок: ${count}; PR з кодом цього релізу чекає, доки їх не виправлено (${SEE}).`);
        continue;
      }
    }
    const prs = rows[2].state === 'так' ? [...new Set([...rows[2].evidence.matchAll(/#(\d{1,6})/g)].map((m) => m[1]))] : [];
    for (const pr of prs) {
      const merged = await isMerged(Number(pr));
      if (merged === undefined) notice(`Release ${key}: whether #${pr} (row 3 of «Перед стартом») is merged was not checked here; CI checks it.`);
      else if (!merged) out.push(`Release ${key}: row 3 of «Перед стартом» names #${pr}, which is not merged: a code PR of this release waits (${SEE}). / Реліз ${key}: рядок 3 «Перед стартом» називає #${pr}, який не злито: PR з кодом цього релізу чекає (${SEE}).`);
    }
  }
  return out;
}
