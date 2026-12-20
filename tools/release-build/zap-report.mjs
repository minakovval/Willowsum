// Створено: 2026-12-20 · Оновлено: 2026-12-20
// NFR-18 (gate «Безпека», C14a): the ZAP scan of the deployed app. Pure helpers plus a small CLI used by
// .github/workflows/zap-scan.yml: check the target, keep only an allow-list of the ZAP report (no personal data),
// apply the blocking threshold and the justified exceptions. Nothing here talks to the network.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

export const RISK = { Informational: 0, Low: 1, Medium: 2, High: 3 };
export const THRESHOLD = 'High'; // NFR-18@beta «0 відкритих зауважень High і вище»
export const MAX_EXCEPTION_DAYS = 90;
const DAY = 86_400_000;
// A real calendar date: Date.parse rolls 2027-02-31 over to 2027-03-03, so the text must survive the round trip.
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** The target is the base address of the deployed app: https, a host name, nothing else. */
export function checkTarget(raw) {
  let u;
  try { u = new URL(String(raw ?? '')); } catch { return { ok: false, error: 'the target is not a URL' }; }
  if (u.protocol !== 'https:') return { ok: false, error: 'the target must be https' };
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return { ok: false, error: 'the target is a bare origin: no credentials, path, query or fragment' };
  if (u.port && u.port !== '443') return { ok: false, error: 'the target must use the default port' };
  const h = u.hostname;
  if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(h) || /^localhost$|\.local$|\.internal$/.test(h)) return { ok: false, error: 'the target is a public host name, not an address or a local name' };
  return { ok: true, origin: u.origin };
}

/** Exceptions: a justification, a date added and an expiry at most 90 days later; an expired one no longer applies. */
export function checkExceptions(list, today) {
  const errors = [];
  const active = new Set();
  if (!Array.isArray(list)) return { errors: ['exceptions must be a list'], active };
  const seen = new Set();
  list.forEach((e, i) => {
    const at = `exception ${i + 1}`;
    const id = String(e?.pluginid ?? '');
    if (!/^\d{1,8}$/.test(id)) return errors.push(`${at}: pluginid is a number`);
    if (seen.has(id)) errors.push(`${at}: plugin ${id} is listed twice`);
    seen.add(id);
    if (typeof e.reason !== 'string' || e.reason.trim().length < 30) return errors.push(`${at}: the justification is at least 30 characters`);
    const added = Date.parse(`${e.added}T00:00:00Z`);
    const expires = Date.parse(`${e.expires}T00:00:00Z`);
    if (!isDay(e.added) || !isDay(e.expires) || Number.isNaN(added) || Number.isNaN(expires)) return errors.push(`${at}: added and expires are dates YYYY-MM-DD`);
    // Otherwise a future «added» keeps an exception alive far beyond 90 days from today.
    if (added > Date.parse(`${today}T00:00:00Z`)) return errors.push(`${at}: the date added is not in the future`);
    if (expires < added || (expires - added) / DAY > MAX_EXCEPTION_DAYS) return errors.push(`${at}: the expiry is within ${MAX_EXCEPTION_DAYS} days of the date added`);
    if (expires >= Date.parse(`${today}T00:00:00Z`)) active.add(id);
  });
  return { errors, active };
}

const PERSONAL = [/[^\s@/]+@[^\s@/]+\.[a-z]{2,}/i, /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, /\b[A-Za-z0-9_-]{32,}\b/];
const idSegment = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s) || /^\d{3,}$/.test(s) || /^[0-9a-f]{16,}$/i.test(s) || /[@%]/.test(s) || s.length > 40;
function cleanPath(uri) {
  let p;
  try { p = new URL(uri).pathname; } catch { return '/?'; }
  return p.split('/').map((s) => (s && idSegment(s) ? ':id' : s)).join('/').slice(0, 120);
}

/** An allow-list copy of the ZAP JSON report: names, risk, counts, method and an id-free path. No evidence, no parameters, no host. */
export function sanitizeReport(zap) {
  const alerts = [];
  for (const site of zap?.site ?? []) {
    for (const a of site.alerts ?? []) {
      const risk = Number(a.riskcode);
      alerts.push({
        pluginid: String(a.pluginid ?? ''),
        name: String(a.name ?? a.alert ?? '').slice(0, 120),
        risk: ['Informational', 'Low', 'Medium', 'High'][risk] ?? 'High', // an unknown risk code fails closed
        confidence: Number(a.confidence) || 0,
        count: Number(a.count) || (a.instances ?? []).length,
        instances: (a.instances ?? []).slice(0, 10).map((i) => ({ method: String(i.method ?? 'GET').slice(0, 7), path: cleanPath(i.uri) })),
      });
    }
  }
  return { generated_by: 'zap-baseline', alerts };
}

/** Defence in depth: the sanitised text holds no e-mail address, token or long secret-shaped string. */
export const personalDataIn = (text) => PERSONAL.some((re) => re.test(text));

/** Verdict: every alert at or above the threshold without an active exception blocks. */
export function evaluate(clean, active, threshold = THRESHOLD) {
  const min = RISK[threshold];
  const blocking = clean.alerts.filter((a) => RISK[a.risk] >= min && !active.has(a.pluginid));
  const excepted = clean.alerts.filter((a) => RISK[a.risk] >= min && active.has(a.pluginid));
  return { ok: blocking.length === 0, threshold, blocking, excepted, total: clean.alerts.length };
}

export function summary(v) {
  const row = (a) => `| ${a.pluginid} | ${a.name.replace(/\|/g, '/')} | ${a.risk} | ${a.count} |`;
  return [
    `### ZAP baseline: ${v.ok ? 'passed' : 'blocked'} (threshold: ${v.threshold} and above; ${v.total} alerts in all)`,
    '',
    ...(v.blocking.length ? ['| Plugin | Alert | Risk | Count |', '| --- | --- | --- | --- |', ...v.blocking.map(row), ''] : []),
    ...(v.excepted.length ? [`Excepted with a justification (.github/zap/exceptions.json): ${v.excepted.map((a) => a.pluginid).join(', ')}`, ''] : []),
  ].join('\n');
}

function main(argv, today = new Date().toISOString().slice(0, 10)) {
  const [cmd, ...args] = argv;
  if (cmd === 'check-target') {
    const r = checkTarget(args[0]);
    if (!r.ok) { console.error(`::error::${r.error}`); return 1; }
    console.log(r.origin);
    return 0;
  }
  if (cmd === 'evaluate') { // raw.json exceptions.json clean.json summary.md
    const [rawPath, excPath, cleanPath_, sumPath] = args;
    const { errors, active } = checkExceptions(JSON.parse(fs.readFileSync(excPath, 'utf8')), today);
    if (errors.length) { for (const e of errors) console.error(`::error::${e}`); return 1; }
    const clean = sanitizeReport(JSON.parse(fs.readFileSync(rawPath, 'utf8')));
    const text = JSON.stringify(clean, null, 2);
    if (personalDataIn(text)) { console.error('::error::the sanitised report still looks like it holds personal data or a token; not published'); return 1; }
    fs.writeFileSync(cleanPath_, `${text}\n`);
    const v = evaluate(clean, active);
    const md = summary(v);
    fs.writeFileSync(sumPath, md);
    console.log(md);
    return v.ok ? 0 : 1;
  }
  console.error('usage: zap-report.mjs check-target <url> | evaluate <raw.json> <exceptions.json> <clean.json> <summary.md>');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main(process.argv.slice(2));
