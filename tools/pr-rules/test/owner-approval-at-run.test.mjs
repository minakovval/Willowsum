// CICD-01 FR 3, owner decision 2026-12-19 («Лише при запуску»): a PR that changes cloud-acting code is merged without
// the owner's approval on the PR when nothing acts on merge; the owner's own manual start (workflow_dispatch, tofu
// apply) is the approval. A workflow that acts on the cloud and starts by itself (push, schedule, any trigger other
// than workflow_dispatch) still needs the approval on the PR; a workflow whose triggers cannot be read fails closed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ownerApprovalNeeded, workflowTriggers } from '../lib/paths.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const wf = (name, content, extra = {}) => ({ filename: `.github/workflows/${name}`, content, ...extra });
const CLOUD = 'jobs:\n  a:\n    permissions:\n      id-token: write\n    steps:\n      - run: tofu apply\n';

test('CICD-01 FR 3 (2026-12-19): the triggers of a workflow are read in every YAML form; an unreadable `on:` is unknown', () => {
  assert.deepEqual(workflowTriggers('on: workflow_dispatch\njobs: {}'), ['workflow_dispatch']);
  assert.deepEqual(workflowTriggers("on: 'workflow_dispatch' # manual\n"), ['workflow_dispatch']);
  assert.deepEqual(workflowTriggers('on: [workflow_dispatch, push]\n'), ['workflow_dispatch', 'push']);
  assert.deepEqual(workflowTriggers('"on":\n  workflow_dispatch:\n    inputs:\n      apply:\n        type: boolean\n'), ['workflow_dispatch']);
  assert.deepEqual(workflowTriggers('on:\n  # comment\n  push:\n    branches: [main]\n  workflow_dispatch:\n'), ['push', 'workflow_dispatch']);
  assert.deepEqual(workflowTriggers('on:\n  - workflow_dispatch\n  - schedule\n'), ['workflow_dispatch', 'schedule']);
  assert.deepEqual(workflowTriggers('true:\n  schedule:\n    - cron: "0 1 * * *"\n'), ['schedule']);
  for (const text of ['jobs: {}', 'on: { push: {} }', 'on:\n', 'on: workflow_dispatch\non: push\n', 'on:\n  ${{ x }}: y\n', 'on:\n  workflow_dispatch:\n  Push!: {}\n']) {
    assert.equal(workflowTriggers(text), null, text);
  }
});

test('CICD-01 FR 3 (2026-12-19): a cloud-acting workflow started only by hand needs no approval on the PR', () => {
  for (const on of ['on: workflow_dispatch\n', 'on:\n  workflow_dispatch:\n    inputs:\n      apply:\n        type: boolean\n']) {
    assert.deepEqual(ownerApprovalNeeded([wf('deploy.yml', on + CLOUD)]), { required: false, reasons: [] }, on);
  }
});

test('CICD-01 FR 3 (2026-12-19): a cloud-acting workflow with any automatic trigger still needs the approval on the PR', () => {
  for (const on of ['on: push\n', 'on: [workflow_dispatch, schedule]\n', 'on:\n  workflow_dispatch:\n  workflow_run:\n    workflows: [ci]\n', 'on: workflow_call\n', 'on: repository_dispatch\n']) {
    const r = ownerApprovalNeeded([wf('deploy.yml', on + CLOUD)]);
    assert.equal(r.required, true, on);
    assert.ok(r.reasons.includes('.github/workflows/deploy.yml: applies infrastructure'), on);
    assert.ok(r.reasons.includes('.github/workflows/deploy.yml: a deploy/release/apply workflow'), on);
  }
});

test('CICD-01 FR 3 (2026-12-19): fails closed — triggers unknown, only a patch, an unreadable change or a cut file list', () => {
  assert.equal(ownerApprovalNeeded([wf('x.yml', 'on: { workflow_dispatch: {} }\n' + CLOUD)]).required, true);
  assert.equal(ownerApprovalNeeded([wf('x.yml', undefined, { patch: '+on: workflow_dispatch\n+    id-token: write' })]).required, true);
  assert.equal(ownerApprovalNeeded([wf('x.yml', undefined, { unreadable: true })]).required, true);
  assert.equal(ownerApprovalNeeded([wf('ok.yml', 'on: workflow_dispatch\n')], { truncated: true }).required, true);
  // The whole text decides: a manual-looking patch of a workflow that also runs on push still needs the approval.
  assert.equal(ownerApprovalNeeded([wf('x.yml', 'on:\n  push:\n  workflow_dispatch:\n' + CLOUD, { patch: '+  workflow_dispatch:' })]).required, true);
});

test('CICD-01 FR 3 (2026-12-19): infrastructure code is applied only by hand, so it needs no approval on the PR', () => {
  const files = [
    { filename: 'infra/start/oidc.tf', patch: '+resource "oci_identity_domains_identity_provider" "gh" {}' },
    { filename: 'infra/start-owner/dns.tf', patch: '+resource "oci_dns_rrset" "www" {}' },
    { filename: 'infra/start/kms.tf', patch: '+resource "oci_vault_secret" "state" {}' },
    { filename: 'infra/start/big.tf', unreadable: true },
  ];
  assert.deepEqual(ownerApprovalNeeded(files), { required: false, reasons: [] });
});

test('CICD-01 FR 3 (2026-12-19): no workflow dispatches a manual-only cloud workflow', () => {
  const dir = path.join(root, '.github/workflows');
  const names = fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n));
  const texts = Object.fromEntries(names.map((n) => [n, fs.readFileSync(path.join(dir, n), 'utf8')]));
  // The manual-only workflows that would act on the cloud: no other workflow may start them (the job token can
  // start a workflow_dispatch run, and that run would then act on merge without the owner).
  const manualCloud = names.filter((n) => {
    const t = workflowTriggers(texts[n]);
    const asIfAutomatic = ownerApprovalNeeded([wf(n, texts[n].replace(/^(['"]?on['"]?|true):.*$/m, 'on: push'))]);
    return t && t.every((x) => x === 'workflow_dispatch') && asIfAutomatic.required;
  });
  assert.ok(manualCloud.includes('image-build.yml'), manualCloud.join());
  for (const n of names) {
    for (const target of manualCloud) {
      if (n === target) continue;
      assert.doesNotMatch(texts[n], new RegExp(`${target.replace('.', '\\.')}[^\\n]*dispatches|workflow run[^\\n]*${target.replace('.', '\\.')}`), `${n} starts ${target}`);
    }
  }
});

test('CICD-01 FR 3 (2026-12-19): the rule text says the approval moved to the owner\'s manual start', () => {
  const rules = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').replace(/\s+/g, ' ');
  assert.match(rules, /acts on the cloud or production automatically on merge or push/);
  assert.match(rules, /owner's own manual start/);
  assert.match(rules, /Agents never write «Схвалюю» or «Approved»/);
});
