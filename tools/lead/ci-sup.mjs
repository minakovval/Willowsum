// usage: node tools/lead/ci-sup.mjs N [N...] — CI verdict of each PR head under the «superseded» rule (acceptCancelled, acceptSuperseded).
// Prints `N OK <text>` or `N NO <text>`. GH_REPO (default minakovval/Willowsum). Needs `gh` logged in.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const repo = process.env.GH_REPO || 'minakovval/Willowsum';
const lib = await import(fileURLToPath(new URL('../pr-rules/lib/merge-ready.mjs', import.meta.url)));
const gh = async (args) => execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64e6 });
const prs = process.argv.slice(2);
const bad = prs.find((n) => !/^[1-9][0-9]*$/.test(n));
if (bad !== undefined) {
  console.error(`not a PR number: ${bad}`);
  process.exit(2);
}
for (const n of prs) {
  const sha = JSON.parse(execFileSync('gh', ['api', `repos/${repo}/pulls/${n}`], { encoding: 'utf8' })).head.sha;
  const v = await lib.ciOn(gh, sha, { acceptCancelled: true, acceptSuperseded: true });
  console.log(n, v.ok ? 'OK' : 'NO', v.text);
}
