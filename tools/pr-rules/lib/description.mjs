// CICD-01 FR 2 (ADR-0008): the PR title starts with the ID of an existing requirement, and the description
// follows .github/pull_request_template.md: it says which requirement, which criteria are covered by which
// tests, how it was tested, and whether sensitive areas are touched.
import fs from 'node:fs';
import path from 'node:path';
import { decisionProblems } from './decision-lines.mjs';
import { lineProblems } from './direction-line.mjs';
import { dependencyProblems } from './dependencies.mjs';
import { processChangeProblems } from './process-changes.mjs';
import { isDocumentsOnly, isFingerprintFile, OWNER_DECISION_LABEL, ownerDecisionFiles } from './paths.mjs';
import { readSpState, spProblems } from './sp-line.mjs';
import { hasWorkKindLine, workKindProblems } from './work-kind.mjs';

/**
 * A requirement ID at the start of the title, optionally as a release slice (`BUD-16@PoC`), followed by `:`, `,`,
 * a space or `(` (e.g. `DS-01 (#32): …`, `BUD-16@PoC: …`). The ID part must have a file in docs/requirements.
 */
const TITLE_ID = /^([A-Z][A-Z0-9]*-\d{2}[a-z]?)(?:@[A-Za-z0-9][A-Za-z0-9.-]*)?(?=[:,\s(])/;
const ID_FILE = /^([A-Z][A-Z0-9]*-\d{2}[a-z]?)\.md$/;

/** Every requirement ID that has a file in docs/requirements/<module>/ (cards and old one-file requirements). */
export function requirementIds(requirementsDir) {
  const ids = new Set();
  for (const entry of fs.readdirSync(requirementsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const name of fs.readdirSync(path.join(requirementsDir, entry.name))) {
      const m = ID_FILE.exec(name);
      if (m) ids.add(m[1]);
    }
  }
  return ids;
}

/** Sections the description must have, in the template's words. */
export const REQUIRED_SECTIONS = ['Requirement', 'Acceptance criteria covered', 'How it was tested', 'Sensitive areas touched'];

/** Split a Markdown body into `## ` sections: heading → text (HTML comments removed). */
export function sections(body) {
  const text = (body ?? '').replace(/\r\n/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const out = new Map();
  let current = null;
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    const h = !inFence && /^##\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      current = h[1].trim();
      if (!out.has(current)) out.set(current, '');
      continue;
    }
    if (current !== null) out.set(current, `${out.get(current)}${line}\n`);
  }
  return out;
}

const tableRows = (text) => text.split('\n').filter((l) => /^\s*\|.*\|\s*$/.test(l));
const isSeparator = (row) => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(row);
const unticked = (line) => /^\s*[-*]\s+\[ \]/.test(line);
const ticked = (line) => /^\s*[-*]\s+\[[xX]\]/.test(line);

/** Owner, 2026-12-23: a documents-only PR that is not sensitive needs no sections and, without one, no SP line. */
export const isShortDescription = ({ files, truncated = false, sensitive }) => isDocumentsOnly(files, { truncated }) && !sensitive?.sensitive;

/**
 * Check a PR's title and body.
 * @param {{ title: string, body: string, ids: Set<string>, sensitive?: { sensitive: boolean, categories: string[] }, files?: { filename: string, previous_filename?: string }[] }} pr
 *   `files`: the PR's changed files (as the API lists them, with `patch`); without them the fingerprint and the
 *   dependency rules are not applied; `filesTruncated`: the API listed fewer files than the PR has;
 *   `labels`: label names (the `owner-decision` rule also fires on `files` that give the label);
 *   `createdAt`: when the PR was created; from the start day of АН-2/АН-3 (direction-line.mjs) the «Напрям:» and plan lines are required, without it they are not;
 *   `reviewIds`: ids of the reviews on the PR (strings); without them a «Технічне рішення» line is checked for format only
 * A documents-only PR (`isDocumentsOnly`; owner, 2026-12-23) needs only the title and, when asked, the owner's line:
 * no sections, and the SP, «Вид роботи», «Напрям» and plan lines are checked only when present.
 * @returns {string[]} problems; empty when the description is fine
 */
export function checkDescription({ title, body, ids, sensitive, files, filesTruncated = false, labels, reviewIds, createdAt }) {
  const problems = [];
  const m = TITLE_ID.exec(title ?? '');
  if (!m) {
    problems.push('The title must start with a requirement ID followed by «:», e.g. «BUD-03: safe-to-spend widget».');
  } else if (!ids.has(m[1])) {
    problems.push(`The title starts with ${m[1]}, but docs/requirements/ has no file for it.`);
  }

  const short = isShortDescription({ files, truncated: filesTruncated, sensitive });
  const secs = sections(body);
  for (const name of short ? [] : REQUIRED_SECTIONS) {
    if (!secs.has(name)) problems.push(`The description has no «## ${name}» section (see .github/pull_request_template.md).`);
  }

  const requirement = (secs.get('Requirement') ?? '').trim();
  if (!short && secs.has('Requirement') && !requirement) {
    problems.push('«Requirement» is empty: link the requirement file (for a migrated requirement, the release view).');
  }

  if (!short && secs.has('Acceptance criteria covered')) {
    const text = secs.get('Acceptance criteria covered');
    const rows = tableRows(text);
    const dataRows = rows.slice(1).filter((r) => !isSeparator(r) && r.replace(/[|\s-]/g, '') !== '');
    if (!text.trim()) {
      problems.push('«Acceptance criteria covered» is empty: map each criterion to the test that covers it.');
    } else if (rows.length > 0 && dataRows.length === 0) {
      problems.push('«Acceptance criteria covered» has a table without rows: add one row per criterion → test.');
    }
  }

  if (!short && secs.has('How it was tested')) {
    const lines = secs
      .get('How it was tested')
      .split('\n')
      .filter((l) => l.trim());
    if (lines.length === 0 || lines.every(unticked)) {
      problems.push('«How it was tested» is empty or has only unticked template items: say what was run.');
    }
  }

  if (sensitive?.sensitive && secs.has('Sensitive areas touched')) {
    const lines = secs.get('Sensitive areas touched').split('\n');
    if (!lines.some(ticked)) {
      problems.push(
        `The PR changes sensitive files (${sensitive.categories.join(', ')}): tick «Sensitive areas touched» — it needs a security review.`,
      );
    }
  }
  problems.push(...fingerprintProblems(files, secs));
  // NFR-15 FR 22: each new dependency (lock file and package.json diff) is justified in the body.
  problems.push(...dependencyProblems(files, secs, { truncated: filesTruncated }));
  // PRC-02: the SP line (malformed or missing: an error for every PR, owner decision 2026-12-11).
  if (!short || readSpState(body).state !== 'missing') problems.push(...spProblems(body).problems);
  // АН-11: a PR that changes AGENTS.md, .claude/ or docs/process/ adds an event to the process change log.
  // A documents-only PR is asked for the event only when it changes the agent rules (the log stays append-only).
  const rules = files?.some((f) => [f.filename, f.previous_filename].some((n) => /(^|\/)(AGENTS\.md|CLAUDE\.md)$|(^|\/)\.claude\//i.test(n ?? '')));
  if (files) problems.push(...processChangeProblems(files, { truncated: filesTruncated, requireEvent: !short || rules }));
  // Owner decision 2026-12-07: one «Вид роботи:» line in every PR body.
  if (!short || hasWorkKindLine(body)) problems.push(...workKindProblems(body));
  // Owner decision 2026-12-11: `owner-decision` needs the owner's line; a technical decision cites the approving review.
  const ownerDecision = Boolean(labels?.includes(OWNER_DECISION_LABEL)) || (files ? ownerDecisionFiles(files).length > 0 : false);
  problems.push(...decisionProblems(body, { ownerDecision, reviewIds }));
  // АН-2, АН-3: the «Напрям:» line against the files, the plan line (from the start day, Q-080 «а»).
  problems.push(...lineProblems(body, { files, truncated: filesTruncated, createdAt, optional: short }));
  return problems;
}

/** The section a fingerprints-only PR must have (owner decision 2026-11-16, item 8). */
export const FINGERPRINT_SECTION = 'Why the tests and code still match';

/** Tests and code: anything the repository builds, runs or tests (`apps/`, `packages/`, `tools/`, `infra/`), but not Markdown. */
const isTestOrCode = (name) => /^(apps|packages|tools|infra)\//.test(name) && !/\.md$/i.test(name);

/**
 * A PR that updates text fingerprints (`--update-fingerprints`) and changes no test or code naming that requirement
 * has re-checked them by reading only: its body says why they still match the requirement (owner decision
 * 2026-11-16, item 8). The diff of a PR whose tests or code name each such requirement shows the re-check itself.
 */
function fingerprintProblems(files, secs) {
  if (!files) return [];
  const names = files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean));
  const ids = [...new Set(names.filter(isFingerprintFile).map((n) => /([A-Z][A-Z0-9]{1,4}-\d{2}[a-z]?)\.fingerprints\.json$/.exec(n)[1]))];
  if (!ids.length) return [];
  // The diff shows the re-check only when a changed test or code file names each re-checked requirement; an
  // unrelated tool or code change does not stand in for it.
  const recheck = files.filter((f) => [f.filename, f.previous_filename].some((n) => n && isTestOrCode(n)));
  if (ids.every((id) => recheck.some((f) => new RegExp(`\\b${id}\\b`).test(f.patch ?? '')))) return [];
  if (!secs.has(FINGERPRINT_SECTION)) {
    return [`The PR changes only text fingerprints (*.fingerprints.json) and no tests or code: add «## ${FINGERPRINT_SECTION}» saying, per changed item, why its tests and code still match the new text (owner decision 2026-11-16, item 8).`];
  }
  if (!secs.get(FINGERPRINT_SECTION).trim()) return [`«${FINGERPRINT_SECTION}» is empty: say, per changed item, why its tests and code still match the new text.`];
  return [];
}
