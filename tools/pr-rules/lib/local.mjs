// Local run of the PR description and sensitive-label checks (owner, 2026-11-13; PRC-02): before pushing or
// PATCHing a PR body, an agent runs what the `traceability` job (pr-description.yml) and the label job
// (pr-sensitive-label.yml) will run, on the branch's diff against the base and the body file it is about to send.
// Same functions as CI (description.mjs, paths.mjs), so the two cannot disagree; only the file list comes from git.
import { execFileSync } from 'node:child_process';
import { PATHS_MODULE } from './fetch.mjs';
import { classifyFiles, isFingerprintFile, ownerApprovalNeeded, ownerDecisionFiles, unionClassification } from './paths.mjs';
import { firstNonMerge } from './sp-first.mjs';
import { TEST_FILE } from './test-lines.mjs';

/**
 * Parse `git diff --name-status -z -M` output into the API's shape: `{ filename, previous_filename?, status }`.
 * A rename or copy (`R100`, `C75`) has two names: the old one first.
 */
export function parseNameStatus(text) {
  const parts = text.split('\0');
  const files = [];
  for (let i = 0; i < parts.length; ) {
    const code = parts[i++];
    if (!code) continue;
    if (/^[RC]/.test(code)) {
      const previous = parts[i++];
      const filename = parts[i++];
      files.push({ filename, previous_filename: previous, status: code[0] === 'R' ? 'renamed' : 'copied' });
    } else {
      const status = { A: 'added', D: 'removed', M: 'modified', T: 'changed' }[code[0]] ?? 'modified';
      files.push({ filename: parts[i++], status });
    }
  }
  return files;
}

/** Parse `git diff --numstat -z --no-renames` into path → { additions, deletions } (a binary file counts 0). */
export function parseNumstat(text) {
  const out = new Map();
  for (const rec of text.split('\0')) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(rec);
    if (m) out.set(m[3], { additions: m[1] === '-' ? 0 : Number(m[1]), deletions: m[2] === '-' ? 0 : Number(m[2]) });
  }
  return out;
}

const git = (root, args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

/**
 * The branch's own commits (`base..HEAD`), oldest first, in the shape spFirstProblems reads: `empty` is filled for the
 * first non-merge one only (its tree equals its parent's).
 */
export function branchCommitsLocal(root, base) {
  const fields = git(root, ['log', '--reverse', '--topo-order', '-z', '--format=%H%n%P%n%B', `${base}..HEAD`]).split('\0').filter(Boolean);
  const commits = fields.map((text) => {
    const [sha, parents, ...message] = text.split('\n');
    return { sha, parents: parents.split(' ').filter(Boolean), message: message.join('\n') };
  });
  const first = firstNonMerge(commits);
  if (first) {
    const tree = (rev) => git(root, ['rev-parse', `${rev}^{tree}`]).trim();
    first.empty = first.parents.length === 1 && tree(first.sha) === tree(first.parents[0]);
  }
  return commits;
}

/**
 * The branch's changed files against `base` (the merge base, as GitHub's PR file list), with the patch of
 * rule, requirement, workflow, test, package.json and lock files and the full text of changed workflows (ownerApprovalNeeded reads it).
 */
export function changedFilesLocal(root, base) {
  const range = `${base}...HEAD`;
  const files = parseNameStatus(git(root, ['diff', '--name-status', '-z', '-M', range]));
  // Line counts as the API's `additions` / `deletions` (the direction line is checked against them); a renamed file counts under its new name.
  const counts = parseNumstat(git(root, ['diff', '--numstat', '-z', '--no-renames', range]));
  for (const f of files) Object.assign(f, counts.get(f.filename) ?? {});
  // With a fingerprints file, the description check reads which requirements the test and code patches name.
  const fingerprints = files.some((f) => [f.filename, f.previous_filename].some((n) => n && isFingerprintFile(n)));
  for (const f of files) {
    const needsPatch =
      /^(AGENTS\.md|CLAUDE\.md|\.claude\/|docs\/requirements\/|docs\/process\/change-log\.jsonl$|\.github\/workflows\/|infra\/)/.test(f.filename) ||
      (fingerprints && /^(apps|packages|tools)\//.test(f.filename)) ||
      // CICD-02@PoC item 2: the warning on weakened tests reads these diffs (never `evaluator/`).
      [f.filename, f.previous_filename].some((n) => n && !n.startsWith('evaluator/') && TEST_FILE.test(n.toLowerCase())) ||
      // NFR-15 FR 22: the description check reads the new dependencies from these diffs.
      /(^|\/)(package\.json|pnpm-lock\.yaml)$/.test(f.filename);
    if (!needsPatch) continue;
    f.patch = git(root, ['diff', range, '--', ...[f.previous_filename, f.filename].filter(Boolean)]);
    if (/(^|\/)package\.json$/.test(f.filename) && f.status !== 'removed') {
      // NFR-15 FR 22: the full manifests, before (merge base) and after, as the CI job reads them.
      try {
        f.headContent = git(root, ['show', `HEAD:${f.filename}`]);
        const mergeBase = git(root, ['merge-base', base, 'HEAD']).trim();
        f.baseContent = f.status === 'added' ? null : git(root, ['show', `${mergeBase}:${f.previous_filename ?? f.filename}`]);
      } catch {
        f.manifestUnread = true;
      }
    }
    if (f.filename.startsWith('.github/workflows/') && f.status !== 'removed') {
      try {
        f.content = git(root, ['show', `HEAD:${f.filename}`]);
      } catch {
        f.unreadable = true;
      }
    }
  }
  return files;
}

/**
 * The sensitive-path map at the base, when the branch edits the map (CI judges such a PR by both maps). Fails
 * closed like baseMapFor: a map that cannot be loaded makes the PR sensitive.
 */
export async function baseMapLocal(root, base, files) {
  const names = files.flatMap((f) => [f.filename, f.previous_filename]);
  if (!names.includes(PATHS_MODULE)) return undefined;
  let text;
  try {
    text = git(root, ['show', `${base}:${PATHS_MODULE}`]);
  } catch {
    return undefined; // the map did not exist at the base
  }
  try {
    const map = await import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
    return map.classifyPaths(files.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)));
  } catch (e) {
    const why = `the map at ${base} could not be loaded (${String(e.message).slice(0, 100)})`;
    return { sensitive: true, categories: ['unlisted'], files: { unlisted: [why] } };
  }
}

/** What CI will decide for these files: sensitivity (labels), the owner-decision label, cloud/production approval. */
export async function localClassification(root, base, files) {
  const sensitive = unionClassification(classifyFiles(files), await baseMapLocal(root, base, files));
  return {
    sensitive,
    ownerDecision: ownerDecisionFiles(files),
    approval: ownerApprovalNeeded(files),
  };
}
