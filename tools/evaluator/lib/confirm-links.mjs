// The evaluator's email-confirmation links (lead decision 2026-12-04, #1140; least privilege, ARC-09).
//
// `pnpm evaluator` gives `pnpm local:dev` a mail sink file in the run's directory (WS_EVALUATOR_MAIL_SINK, mode 0600);
// the app's synthetic mail adapter appends there one JSON line {to, subject, text} per letter to an `@example.com`
// persona. Scenarios never see that file, a database URL or SQL: they ask this loopback endpoint, with the run's
// random token, for the newest confirmation link of one persona.
//
//   WS_EVALUATOR_CONFIRM_URL    http://127.0.0.1:<ephemeral port>
//   WS_EVALUATOR_CONFIRM_TOKEN  64 hex characters, new for every run
//
//   GET <WS_EVALUATOR_CONFIRM_URL>/confirmation-link?email=<persona@example.com>
//   Authorization: Bearer <WS_EVALUATOR_CONFIRM_TOKEN>
//
//   200 {"link": "<web origin>/#/verify?token=…"}  the link of the newest confirmation letter to that address
//   400 {"error": "not-a-synthetic-persona"}       the address is not one address ending in @example.com
//   403 {"error": "forbidden"}                     the token is wrong or missing
//   404 {"error": "no-link"}                       no confirmation letter yet (the app sends it in the background)
//   404 {"error": "not-found"} / 405               another path / method
//   500 {"error": "sink-unreadable"}               the sink file could not be read
//
// No sink (the runner did not make one) → no endpoint and neither variable: a scenario that needs a confirmed
// account reports BLOCKED, as before.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';

export const CONFIRM_PATH = '/confirmation-link';
export const LOOPBACK = '127.0.0.1';
const PERSONA = /^[^\s@]{1,64}@example\.com$/i;
const CONFIRMATION_LINK = /https?:\/\/[^\s/]+\/#\/verify\?token=[^\s]+/;

/** A synthetic persona of the evaluator: one address ending in `@example.com`. */
export function isSyntheticPersona(email) {
  return typeof email === 'string' && PERSONA.test(email);
}

/**
 * The newest confirmation link in the sink's text for `email` (case-insensitive), or undefined. Lines of other
 * addresses, other letters (no `#/verify?token=` link) and broken lines are skipped; a newer letter wins (the app
 * revokes the older links when it sends a new one).
 */
export function newestConfirmationLink(sinkText, email) {
  if (!isSyntheticPersona(email)) return undefined;
  const wanted = email.toLowerCase();
  const lines = sinkText.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let letter;
    try {
      letter = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (typeof letter?.to !== 'string' || letter.to.toLowerCase() !== wanted || !isSyntheticPersona(letter.to)) continue;
    const link = typeof letter.text === 'string' ? CONFIRMATION_LINK.exec(letter.text)?.[0] : undefined;
    if (link) return link;
  }
  return undefined;
}

/** The run's sink file, made empty with mode 0600 (never an existing file). */
export function createMailSink(file) {
  fs.writeFileSync(file, '', { mode: 0o600, flag: 'wx' });
  return file;
}

function tokenMatches(header, token) {
  const given = /^Bearer ([0-9a-f]{64})$/.exec(header ?? '')?.[1];
  if (!given) return false;
  return crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
}

function answer(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

/**
 * Starts the endpoint on 127.0.0.1 and an ephemeral port, or returns undefined when there is no sink (fail closed).
 * Resolves `{ url, token, address, close }`.
 */
export async function startConfirmLinkServer({ sinkFile, token = crypto.randomBytes(32).toString('hex') } = {}) {
  if (!sinkFile) return undefined;
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('the confirmation endpoint token is 64 hex characters');
  const server = http.createServer((req, res) => {
    // The token first: without it nothing else (path, address, whether a letter exists) is answered.
    if (!tokenMatches(req.headers.authorization, token)) return answer(res, 403, { error: 'forbidden' });
    const url = new URL(req.url ?? '/', `http://${LOOPBACK}`);
    if (url.pathname !== CONFIRM_PATH) return answer(res, 404, { error: 'not-found' });
    if (req.method !== 'GET') {
      res.setHeader('allow', 'GET');
      return answer(res, 405, { error: 'method-not-allowed' });
    }
    const email = url.searchParams.get('email');
    if (!isSyntheticPersona(email)) return answer(res, 400, { error: 'not-a-synthetic-persona' });
    let text = '';
    try {
      text = fs.readFileSync(sinkFile, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') return answer(res, 500, { error: 'sink-unreadable' });
    }
    const link = newestConfirmationLink(text, email);
    return link ? answer(res, 200, { link }) : answer(res, 404, { error: 'no-link' });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, LOOPBACK, resolve);
  });
  const address = server.address();
  return {
    url: `http://${LOOPBACK}:${address.port}`,
    token,
    address,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

/** The scenario variables of the endpoint: both names, or none when there is no endpoint. */
export function confirmLinkScenarioEnv(endpoint) {
  return endpoint ? { WS_EVALUATOR_CONFIRM_URL: endpoint.url, WS_EVALUATOR_CONFIRM_TOKEN: endpoint.token } : {};
}
