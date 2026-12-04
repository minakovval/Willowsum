// The evaluator's confirmation links (#1140; lead decision 2026-12-04): scenarios get a loopback endpoint and a
// per-run token, never a database URL or the sink file. No database, app or browser needed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import {
  CONFIRM_PATH,
  confirmLinkScenarioEnv,
  createMailSink,
  isSyntheticPersona,
  newestConfirmationLink,
  startConfirmLinkServer,
} from '../lib/confirm-links.mjs';
import { localDevEnv, scenarioEnv } from '../lib/run.mjs';

const WEB = 'http://localhost:5176';
const letter = (to, token, subject = 'Підтвердьте email для Willowsum') =>
  JSON.stringify({ to, subject, text: `Вітаємо!\n\nПосилання:\n${WEB}/#/verify?token=${token}\n\nДіє 24 години.` });
const reset = (to) => JSON.stringify({ to, subject: 'Скидання пароля', text: `${WEB}/#/password/reset` });

describe('pnpm evaluator: confirmation links for scenarios', () => {
  let dir;
  let sink;
  let endpoint;
  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-evaluator-confirm-'));
    sink = createMailSink(path.join(dir, 'mail-sink.jsonl'));
    fs.appendFileSync(
      sink,
      [
        letter('olena@example.com', 'old'),
        reset('olena@example.com'),
        letter('Olena@Example.com', 'newest'),
        letter('taras@example.com', 'taras'),
        // Never written by the adapter (it drops other domains), but the endpoint refuses them on its own too.
        letter('olena@example.org', 'other-domain'),
        '{broken',
      ].join('\n') + '\n',
    );
    endpoint = await startConfirmLinkServer({ sinkFile: sink });
  });
  after(async () => {
    await endpoint?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const ask = (email, headers = { authorization: `Bearer ${endpoint.token}` }, method = 'GET') =>
    fetch(`${endpoint.url}${CONFIRM_PATH}?email=${encodeURIComponent(email)}`, { method, headers });

  it('scenarioEnv still drops WS_EVALUATOR_CONFIRM_PG_URL, the mail sink and a caller\'s endpoint variables', () => {
    const env = scenarioEnv(
      {
        PATH: '/bin',
        WS_EVALUATOR_CONFIRM_PG_URL: 'postgres://reader@127.0.0.1/ws_t_evaluator_0a1b2c3d',
        WS_EVALUATOR_MAIL_SINK: '/tmp/run/mail-sink.jsonl',
        WS_EVALUATOR_CONFIRM_URL: 'http://elsewhere.example',
        WS_EVALUATOR_CONFIRM_TOKEN: 'f'.repeat(64),
      },
      { WS_EVALUATOR_BASE_URL: WEB, ...confirmLinkScenarioEnv(endpoint) },
    );
    assert.deepEqual(env, {
      PATH: '/bin',
      WS_EVALUATOR_BASE_URL: WEB,
      WS_EVALUATOR_CONFIRM_URL: endpoint.url,
      WS_EVALUATOR_CONFIRM_TOKEN: endpoint.token,
    });
    assert.ok(!Object.values(env).some((v) => v.startsWith('postgres')), 'no database URL reaches a scenario');
  });

  it('the app gets the run\'s sink, never a caller\'s one', () => {
    const run = { database: 'ws_t_evaluator_0a1b2c3d', stateDir: '/tmp/run/dev', webPort: 5174 };
    const caller = { PATH: '/bin', WS_EVALUATOR_MAIL_SINK: '/elsewhere/sink.jsonl' };
    assert.equal(localDevEnv(caller, { ...run, mailSink: sink }).WS_EVALUATOR_MAIL_SINK, sink);
    assert.equal('WS_EVALUATOR_MAIL_SINK' in localDevEnv(caller, run), false);
  });

  it('the sink file is new, empty at the start and mode 0600', () => {
    const fresh = createMailSink(path.join(dir, 'fresh.jsonl'));
    assert.equal(fs.statSync(fresh).mode & 0o777, 0o600);
    assert.equal(fs.readFileSync(fresh, 'utf8'), '');
    assert.throws(() => createMailSink(fresh), /EEXIST/, 'an existing file is never reused');
  });

  it('gives the newest confirmation link of an @example.com persona, case-insensitive', async () => {
    const r = await ask('olena@example.com');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await r.json(), { link: `${WEB}/#/verify?token=newest` });
    assert.deepEqual(await (await ask('TARAS@example.com')).json(), { link: `${WEB}/#/verify?token=taras` });
  });

  it('links come only for @example.com personas', async () => {
    for (const email of ['olena@example.org', 'olena@example.com.evil.test', 'olena@sub.example.com', 'a, b@example.com', '']) {
      const r = await ask(email);
      assert.equal(r.status, 400, email);
      assert.deepEqual(await r.json(), { error: 'not-a-synthetic-persona' });
    }
    assert.equal(isSyntheticPersona('olena@example.com'), true);
    assert.equal(newestConfirmationLink(fs.readFileSync(sink, 'utf8'), 'olena@example.org'), undefined);
  });

  it('a persona without a confirmation letter yet gets 404 no-link (a password reset letter is not one)', async () => {
    const r = await ask('nobody@example.com');
    assert.equal(r.status, 404);
    assert.deepEqual(await r.json(), { error: 'no-link' });
    assert.equal(newestConfirmationLink(reset('ira@example.com'), 'ira@example.com'), undefined);
  });

  it('a wrong or missing token gets 403 and learns nothing else', async () => {
    const wrong = endpoint.token.replace(/^./, (c) => (c === '0' ? '1' : '0'));
    for (const headers of [{}, { authorization: `Bearer ${wrong}` }, { authorization: endpoint.token }, { authorization: `Basic ${endpoint.token}` }]) {
      const r = await ask('olena@example.com', headers);
      assert.equal(r.status, 403, JSON.stringify(headers));
      assert.deepEqual(await r.json(), { error: 'forbidden' });
    }
    const other = await fetch(`${endpoint.url}/elsewhere`);
    assert.equal(other.status, 403);
  });

  it('only GET on the one path', async () => {
    assert.equal((await ask('olena@example.com', undefined, 'POST')).status, 405);
    const r = await fetch(`${endpoint.url}/`, { headers: { authorization: `Bearer ${endpoint.token}` } });
    assert.equal(r.status, 404);
  });

  it('the server binds to loopback only, on an ephemeral port, with a new 64-hex token per run', async () => {
    assert.equal(endpoint.address.address, '127.0.0.1');
    assert.equal(endpoint.address.family, 'IPv4');
    assert.match(endpoint.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(endpoint.token, /^[0-9a-f]{64}$/);
    const second = await startConfirmLinkServer({ sinkFile: sink });
    try {
      assert.notEqual(second.token, endpoint.token);
      assert.notEqual(second.address.port, endpoint.address.port);
    } finally {
      await second.close();
    }
  });

  it('fails closed when the sink is off: no endpoint, and a scenario sees neither variable', async () => {
    assert.equal(await startConfirmLinkServer({}), undefined);
    assert.equal(await startConfirmLinkServer({ sinkFile: '' }), undefined);
    assert.deepEqual(confirmLinkScenarioEnv(undefined), {});
    const env = scenarioEnv({ PATH: '/bin', WS_EVALUATOR_CONFIRM_PG_URL: 'postgres://x' }, { ...confirmLinkScenarioEnv(undefined) });
    assert.deepEqual(env, { PATH: '/bin' });
  });
});
