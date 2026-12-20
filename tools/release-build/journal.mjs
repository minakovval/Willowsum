// Створено: 2026-12-20
// CICD-05@cloud FR 6, CICD-08@cloud FR 4 (wave-9 row C5e, part 2): the release journal record of a delivery run —
// version, time, who approved, the PRs and requirement IDs between the previous live release and this one, the smoke
// result and the outcome. Pure functions plus one writer; index.mjs feeds them (git, gh api, env).
// Place: a GitHub deployment record in the environment `production` (owner decision 2026-12-20 «Розгортання в
// GitHub»). Only `writeJournal` knows the place: another one is another branch there.

export const JOURNAL_PLACE = 'github-deployment';
const ENVIRONMENT = 'production';
const MAX_PRS = 100;

// The server's line (infra/server/deploy, record()): result last, from a fixed alphabet (no quotes, `$` or backticks).
const SERVER_LINE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z) action=(release|rollback) tag=([0-9a-f]{7}) digest=(sha256:[0-9a-f]{64}|-) previous=([0-9a-f]{7}|-) restore=([A-Za-z0-9_.-]{1,80}) smoke=(ok|failed|-) seconds=(\d{1,6}) result=([A-Za-z0-9 ,;:()._/-]{1,200})$/;

/** The server journal line in its fixed form, or null for anything else (missing, cut, or with other characters). */
export function parseServerLine(text) {
  const m = SERVER_LINE.exec(typeof text === 'string' ? text : '');
  if (!m) return null;
  const dash = (v) => (v === '-' ? null : v);
  return { at: m[1], action: m[2], tag: m[3], digest: dash(m[4]), previous: dash(m[5]), restore: dash(m[6]), smoke: m[7], seconds: Number(m[8]), result: m[9] };
}

/**
 * The PRs and requirement IDs of a range of main, from its commit subjects (one per line; squash merges end in
 * «(#N)»). `known(id)` says whether a requirement source of that ID exists, so «UTF-8» or a branch name never counts.
 */
export function changesOf(subjects, known) {
  const lines = String(subjects ?? '').split('\n').filter((l) => l.trim());
  const prs = new Set();
  const ids = new Set();
  for (const s of lines) {
    const pr = /\(#(\d{1,7})\)\s*$/.exec(s);
    if (pr) prs.add(Number(pr[1]));
    for (const [id] of s.matchAll(/\b[A-Z]{2,5}-\d{2,3}[a-z]?\b/g)) if (known(id)) ids.add(id);
  }
  const sorted = [...prs].sort((a, b) => a - b);
  return { prs: sorted.slice(0, MAX_PRS), requirements: [...ids].sort(), commits: lines.length, truncated: sorted.length > MAX_PRS };
}

/**
 * The journal entry of one run: `approval` is the approval record (approvalRecord), `server` the parsed server line
 * or null, `job` the result of the deploy job, `changes` from changesOf or null. Success only when the server line is
 * this release's, says ok, and the job succeeded.
 */
export function journalEntry({ approval, server, job, changes }) {
  const ours = server && server.action === approval.action && server.tag === approval.tag ? server : null;
  const state = !ours ? 'error' : ours.result === 'ok' && job === 'success' ? 'success' : 'failure';
  const record = {
    journal: 'willowsum-release/1',
    action: approval.action,
    version: { tag: approval.tag, commit: approval.commit, digest: approval.digest ?? ours?.digest ?? null },
    approvedBy: approval.approvedBy,
    approvedAt: approval.at,
    // CICD-08 FR 4 «хто запросив»: the owner's run is both the request and the approval (rule of 2026-12-19).
    requestedBy: approval.approvedBy,
    run: approval.run,
    at: ours?.at ?? null,
    previous: ours?.previous ?? null,
    restorePoint: ours?.restore ?? null,
    smoke: ours?.smoke ?? '-',
    seconds: ours?.seconds ?? null,
    result: ours ? ours.result : 'no server journal line (the delivery stopped before the server or its output was unreadable)',
    changes: ours && changes ? { from: ours.previous, direction: approval.action === 'rollback' ? 'removed' : 'added', ...changes } : null,
  };
  const description = `${record.action} ${record.version.tag}: smoke ${record.smoke}, ${record.result}`.slice(0, 140);
  const c = record.changes;
  const lines = [
    `## Журнал релізів: ${record.action === 'rollback' ? 'відкат' : 'випуск'} \`${record.version.tag}\``,
    '',
    `- Версія: коміт \`${record.version.commit}\`, образ \`${record.version.digest ?? '—'}\``,
    `- Час на сервері (UTC): ${record.at ?? '—'}; попередня версія: ${record.previous ?? '—'}; точка відновлення: ${record.restorePoint ?? '—'}`,
    `- Хто запросив і схвалив: обліковий запис \`${record.approvedBy}\`, ручний запуск ${record.approvedAt}`,
    `- smoke: ${record.smoke}`,
    `- ${record.action === 'rollback' ? 'Час відкату' : 'Тривалість'}: ${record.seconds ?? '—'} с`,
    `- Результат: ${record.result} (${state})`,
    c
      ? `- ${c.direction === 'removed' ? 'Знято' : 'Додано'} від \`${c.from ?? '—'}\`: PR ${c.prs.map((n) => `#${n}`).join(', ') || '—'}${c.truncated ? ' (перші 100)' : ''}; вимоги: ${c.requirements.join(', ') || '—'}`
      : '- PR і вимоги: — (немає попередньої версії або рядка сервера)',
    `- Запуск: ${record.run}`,
  ];
  return { state, record, description, markdown: `${lines.join('\n')}\n` };
}

/**
 * The one writer of the journal. `api(method, route, body)` returns the parsed JSON answer (index.mjs: gh api).
 * github-deployment: a deployment in `production` with the record as its payload, then its status. The deployment ref is
 * `main`, because `production` allows deployments only from branch main (lead decision 2026-12-20); the released or
 * rolled-back commit is `payload.version.commit`.
 */
export function writeJournal(entry, { repo, api, place = JOURNAL_PLACE }) {
  if (place !== 'github-deployment') throw new Error(`unknown journal place ${String(place).slice(0, 40)}`);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || repo.includes('..')) throw new Error('the repository name is malformed');
  const { record, description, state } = entry;
  const created = api('POST', `repos/${repo}/deployments`, {
    ref: 'main',
    task: record.action === 'rollback' ? 'deploy:rollback' : 'deploy',
    environment: ENVIRONMENT,
    auto_merge: false,
    required_contexts: [],
    production_environment: true,
    transient_environment: false,
    description,
    payload: record,
  });
  const id = created?.id;
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('GitHub returned no deployment id');
  api('POST', `repos/${repo}/deployments/${id}/statuses`, { state, environment: ENVIRONMENT, log_url: record.run, description });
  return id;
}
