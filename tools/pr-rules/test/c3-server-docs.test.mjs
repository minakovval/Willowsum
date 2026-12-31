// Створено: 2026-12-11 · Оновлено: 2026-12-31
// C3 (CICD-07 FR1, NFR-01 FR1): the owner guide of the server base and the DNS task. They live here, not in
// tools/infra-check, because the infra job is skipped on a docs-only change (ci-paths.test.mjs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const ROOT = new URL('../../../', import.meta.url).pathname;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const guide = read('docs/ops/server-base.md');
const task = read('docs/ops/browser-tasks/09-dns-app-mirasum-com.md');

test('CICD-07@cloud FR 1: the owner\'s steps have a fixed order, the SSH rule of 2026-12-21 is stated, and every step says how to roll back', () => {
  // Owner decision 2026-12-21 «Закрити після запуску» (#2155) replaced «port 22 stays open» (Q-067).
  assert.match(guide, /SSH на порту 22 — лише за ключем і лише до першого запуску сервера, після нього порт закривають \(2026-12-21 «Закрити після запуску»/);
  assert.match(guide, /## 1\. Зарезервована публічна адреса[^]*## 2\. Запис DNS[^]*## 3\. Основа сервера[^]*## 4\. Перевірка/);
  assert.match(guide, /рівно одне створення[^]*replace[^]*стоп/i, 'the plan must show one create and nothing else');
  assert.match(guide, /Відкат: адреса[^]*prevent_destroy/);
  assert.match(guide, /Відкат \(кожен пункт окремо\)[^]*docker compose down[^]*unattended-upgrades[^]*apt-get purge docker-ce/);
  assert.match(guide, /ідемпотентний/);
  assert.match(guide, /Strict-Transport-Security|strict-transport-security: max-age=31536000; includeSubDomains/i);
  assert.match(guide, /No public IP/, 'the ephemeral address is removed first: one public IP per private IP');
  assert.match(guide, /GitHub-токена немає/);
});

test('Release cloud row 10: the DNS record is an owner browser task: one A record, nothing else in the zone touched', () => {
  for (const h of ['## Для кого цей текст', '## Що вже є', '## Мета', '## Жорсткі правила', '## Кроки', '## Звіт власнику']) assert.ok(task.includes(h), h);
  assert.match(task, /Type \*\*A\*\*; Host \*\*`app`\*\*/);
  assert.match(task, /`app\.mirasum\.com`/);
  assert.match(task, /dig \+short NS mirasum\.com/);
  assert.match(task, /Не змінюй і не видаляй жодного іншого запису зони/);
  assert.match(task, /ЗУПИНКА/);
  assert.match(task, /Без платежів/);
  const integrations = read('docs/ops/integrations.md');
  assert.match(integrations, /browser-task-09[^\n]*browser-tasks\/09-dns-app-mirasum-com\.md/);
  assert.match(integrations, /server-base\.md/);
});

test('CICD-12@cloud FR 1: no OCID, IP address, e-mail or secret in the guide or the DNS task', () => {
  for (const [f, t] of [['docs/ops/server-base.md', guide], ['docs/ops/browser-tasks/09-dns-app-mirasum-com.md', task]]) {
    assert.doesNotMatch(t, /ocid1\.[a-z]+\.oc1\.[.a-z0-9]{6,}/, `${f}: OCID`);
    assert.doesNotMatch(t, /\b(?:\d{1,3}\.){3}\d{1,3}\b/, `${f}: IPv4 address`);
    assert.doesNotMatch(t, /[\w.+-]+@[\w-]+\.[\w.-]+/, `${f}: e-mail`);
    assert.doesNotMatch(t, /(password|token|secret|api[_-]?key)\s*[:=]\s*\S{8,}/i, `${f}: secret-shaped value`);
  }
});

test('CICD-05: the server guide trusts only the app address, and the CAPTCHA task drops the old one', () => {
  const { appHost } = JSON.parse(read('brand/brand.json'));
  for (const name of ['WS_WEB_ORIGIN', 'WS_ALLOWED_ORIGINS'])
    assert.deepEqual([...guide.matchAll(new RegExp(`${name}=(https?:[^\\s\`]*)`, 'g'))].map((m) => m[1]), [`https://${appHost}`], name);
  assert.doesNotMatch(guide, /willowsum\.mina\.yachts/);
  const captcha = read('docs/ops/browser-tasks/01-mail-captcha.md');
  assert.ok(captcha.includes(`\`<ХОСТ>\` = **\`${appHost}\`**`));
  assert.match(captcha, /прибери з нього стару адресу `willowsum\.mina\.yachts`/);
});
