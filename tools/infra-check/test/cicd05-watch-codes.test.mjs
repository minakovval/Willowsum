// Security review of PR #2112 (C5e part 3, CICD-05@cloud FR 4): the counter parsing of infra/server/watch counts as
// errors only 5xx answers of the site handler, every site answer as a request, and yields two integers whatever the
// metrics text holds (no value of the metrics output reaches the shell as anything but a number). Synthetic values only.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { REPO_ROOT } from '../lib/hcl.mjs';

const watchSource = fs.readFileSync(path.join(REPO_ROOT, 'infra/server/watch'), 'utf8');

function counters(metricsText) {
  const fn = watchSource.match(/^read_counters\(\) \{[\s\S]*?^\}$/m);
  assert.ok(fn, 'read_counters is a function of the watch');
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c5e-codes-'));
  fs.mkdirSync(path.join(T, 'bin'));
  fs.writeFileSync(path.join(T, 'metrics.txt'), metricsText);
  fs.writeFileSync(path.join(T, 'bin/docker'), '#!/usr/bin/env bash\ncat "$T/metrics.txt"\n', { mode: 0o755 });
  const r = spawnSync('bash', ['-c', `set -euo pipefail\n${fn[0]}\nread_counters`], { env: { PATH: `${T}/bin:${process.env.PATH}`, T }, encoding: 'utf8' });
  fs.rmSync(T, { recursive: true });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
const line = (code, n, handler = 'subroute') => `caddy_http_request_duration_seconds_count{code="${code}",handler="${handler}",method="GET",server="srv0"} ${n}`;

test('CICD-05@cloud FR 4: 4xx answers (an outsider can cause them at will) are requests, never errors; only 5xx of the site handler are', () => {
  const text = [line(200, 900), line(404, 5000), line(401, 300), line(429, 50), line(500, 3), line(502, 2), line(500, 70, 'static_response'), ''].join('\n');
  assert.equal(counters(text), '6255 5');
});

test('CICD-05@cloud FR 4: whatever the metrics text holds, the watch gets two integers', () => {
  const text = [line(200, '1.5e+06'), line(503, 'NaN'), 'caddy_http_request_duration_seconds_count{code="500",handler="subroute"} $(id)', '# junk; rm -rf /', ''].join('\n');
  assert.match(counters(text), /^-?\d+ -?\d+$/);
});

test('CICD-05@cloud FR 4: an alert hook that ignores SIGTERM is killed, so it cannot hold the delivery lock', () => {
  const fn = watchSource.match(/^alert\(\) \{[\s\S]*?^\}$/m);
  assert.ok(fn);
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'c5e-hook-'));
  fs.writeFileSync(path.join(T, 'alert'), "#!/usr/bin/env bash\ntrap '' TERM\nwhile :; do sleep 1; done\n", { mode: 0o755 });
  const src = fn[0].replace('timeout -k 5 30', 'timeout -k 1 1');
  const started = Date.now();
  const r = spawnSync('bash', ['-c', `app='${T}'\n${src}\nalert x`], { encoding: 'utf8', timeout: 20_000 });
  fs.rmSync(T, { recursive: true });
  assert.equal(r.error, undefined, 'the hook was not killed');
  assert.ok(Date.now() - started < 10_000);
});
