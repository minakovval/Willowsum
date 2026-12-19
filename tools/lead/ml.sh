#!/bin/bash
# usage: ml.sh N  — wait until the latest run of every check on the head is green, then squash-merge
# Env: SC=1 after a sync confirmation (also waits for merge-gate and runs merge-ready --sync-confirm);
#      CLAUDE_SESSION_URL (required): the Claude-Session trailer of the merge commit; CLAUDE_MODEL_FAMILY (default Opus).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
N=${1:?usage: ml.sh N}
: "${CLAUDE_SESSION_URL:?CLAUDE_SESSION_URL is not set: the merge commit needs the Claude-Session trailer (the coordinating session URL)}"
SC=${SC:-}; export SC
need_wt
H=$(gh api "repos/$GH_REPO/pulls/$N" --jq .head.sha)
gh api -X POST "repos/$GH_REPO/pulls/$N/ccr/ready_for_review" >/dev/null 2>&1
o=""
for i in $(seq 1 80); do
  o=$(gh api "repos/$GH_REPO/commits/$H/check-runs?per_page=100" --jq '[.check_runs[]|{n:.name,s:.status,c:.conclusion,t:.started_at}]|group_by(.n)|map(max_by(.t))|.[]|select(.c!="success" and .c!="skipped")|select(env.SC==null or env.SC=="" or .n!="merge-gate")|"\(.n) \(.s) \(.c)"')
  n=$(gh api "repos/$GH_REPO/commits/$H/check-runs?per_page=100" --jq '[.check_runs[]|select(.name=="requirements" or .name=="web")]|length')
  [ -z "$o" ] && [ "${n:-0}" -ge 2 ] && break
  echo "$o" | grep -q -e failure -e timed_out && { echo "RED $H: $o"; exit 1; }
  sleep 30
done
[ -n "$o" ] && { echo "TIMEOUT $H: $o"; exit 1; }
[ -n "$SC" ] && (cd "$LEAD_WT" && node tools/pr-rules/merge-ready.mjs "$N" --sync-confirm 2>&1 | tail -n 6)
# after a sync-confirm, wait for merge-gate to re-run green on the head
[ -n "$SC" ] && for i in $(seq 1 30); do g=$(gh api "repos/$GH_REPO/commits/$H/check-runs?check_name=merge-gate" --jq '[.check_runs[]]|max_by(.started_at)|"\(.status) \(.conclusion)"'); echo "gate $g"; [ "$g" = "completed success" ] && break; sleep 30; done
mr=$(cd "$LEAD_WT" && node tools/pr-rules/merge-ready.mjs "$N" 2>&1); echo "$mr" | tail -n 15
# merge-checklist: a cancelled run counts when a newer run of the same name succeeded on the head (latest-per-name loop above is green)
fails=$(echo "$mr" | grep '^FAIL'); other=$(echo "$fails" | grep -v -E '^FAIL CI: not green on [0-9a-f]+: (traceability=cancelled(, )?)+$')
# PRC-02 superseded rule (lib ciOn acceptSuperseded, lead decision 2026-12-11): only CI failing, and CI OK under it
sup=$(node "$LEAD_DIR/ci-sup.mjs" "$N" 2>&1); echo "$sup"
[ "$(echo "$fails" | wc -l)" = 1 ] && echo "$fails" | grep -q '^FAIL CI: not green' && echo "$sup" | grep -q "^$N OK " && { echo "SUPERSEDED accepted"; fails=""; mr="${mr//NOT READY/READY-SUP}"; }
echo "$mr" | grep -q "NOT READY" && { [ -n "$fails" ] && [ -z "$other" ] && echo "TWIN cancelled traceability accepted (newer success on head)" || { echo "MERGE-READY NOT READY $H"; exit 1; }; }
for t in 1 2 3; do
  r=$(gh api -X PUT "repos/$GH_REPO/pulls/$N/merge" -f merge_method=squash -f sha="$H" -f commit_title="$(gh api "repos/$GH_REPO/pulls/$N" --jq .title) (#$N)" -f commit_message=$'Co-Authored-By: Claude '"${CLAUDE_MODEL_FAMILY:-Opus}"$'\nClaude-Session: '"$CLAUDE_SESSION_URL" --jq '"\(.merged) \(.sha)"' 2>&1)
  echo "$r"; echo "$r" | grep -q '^true' && exit 0; sleep 60
done
exit 1
