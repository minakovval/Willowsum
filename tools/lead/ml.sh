#!/bin/bash
# usage: ml.sh N  — wait until the latest run of every check on the head is green, then squash-merge
# Env: SC=1 after a sync confirmation (also waits for merge-gate and runs merge-ready --sync-confirm);
#      CLAUDE_SESSION_URL (required): the Claude-Session trailer of the merge commit; CLAUDE_MODEL_FAMILY (default Opus).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
N=${1:?usage: ml.sh N}; need_pr "$N"
: "${CLAUDE_SESSION_URL:?CLAUDE_SESSION_URL is not set: the merge commit needs the Claude-Session trailer (the coordinating session URL)}"
[[ $CLAUDE_SESSION_URL =~ ^https://claude\.ai/code/session_[A-Za-z0-9]+$ ]] || { echo "CLAUDE_SESSION_URL must be https://claude.ai/code/session_<id>"; exit 2; }
F=${CLAUDE_MODEL_FAMILY:-Opus}; [[ $F =~ ^[A-Za-z]+$ ]] || { echo "CLAUDE_MODEL_FAMILY must be letters only (Opus, Sonnet, Haiku)"; exit 2; }
SC=${SC:-}; export SC
need_wt
# merge-ready runs with the rules of origin/main, never a stale checkout
timeout 240 git -C "$LEAD_WT" fetch -q origin main && git -C "$LEAD_WT" checkout -q --detach origin/main || { echo "LEAD_WT not on origin/main"; exit 1; }
H=$(gh api "repos/$GH_REPO/pulls/$N" --jq .head.sha)
# a fix equal to the reviewers' marked patches is confirmed by the script, as a sync is (merge-ready --sync-confirm)
[ -z "$SC" ] && (cd "$LEAD_WT" && timeout 300 node tools/pr-rules/merge-ready.mjs --patch-check "$N" 2>&1) | grep -q '^PATCH-CONFIRM PENDING$' && SC=1
gh api -X POST "repos/$GH_REPO/pulls/$N/ccr/ready_for_review" >/dev/null 2>&1
o=""
# heavy-tests-deferred green = the heavy tests of this head have not run (owner 2026-12-21): wait for the full run
# The draft's run of the commit may go on next to the full one (owner 2026-12-25): of two pr-checks.yml runs the newer
# check suite counts, whatever the start times, and anything still going is waited for.
for i in $(seq 1 160); do
  o=$(gh api "repos/$GH_REPO/commits/$H/check-runs?per_page=100" --jq '[.check_runs[]|{n:.name,s:.status,c:.conclusion,t:.started_at,k:.check_suite.id}]|([.[]|select(.n=="changes" or .n=="heavy-tests-deferred")|.k]) as $p|(group_by(.n)|map(max_by([(if (.k as $k|$p|index($k)) then .k else 0 end),.t]))) as $last|($last+[.[]|select(.s!="completed")]|unique_by([.n,.k]))|.[]|select((.c!="success" and .c!="skipped") or (.n=="heavy-tests-deferred" and .c!="skipped"))|select(env.SC==null or env.SC=="" or .n!="merge-gate")|"\(.n) \(.s) \(.c)"')
  n=$(gh api "repos/$GH_REPO/commits/$H/check-runs?per_page=100" --jq '[.check_runs[]|select(.name=="requirements" or .name=="web")]|length')
  [ -z "$o" ] && [ "${n:-0}" -ge 2 ] && break
  echo "$o" | grep -q -e failure -e timed_out && { echo "RED $H: $o"; exit 1; }
  sleep 30
done
[ -n "$o" ] && { echo "TIMEOUT $H: $o"; exit 1; }
[ -n "$SC" ] && (cd "$LEAD_WT" && node tools/pr-rules/merge-ready.mjs "$N" --sync-confirm 2>&1 | tail -n 6)
# after a sync-confirm, wait for merge-gate to re-run green on the head
[ -n "$SC" ] && for i in $(seq 1 30); do g=$(gh api "repos/$GH_REPO/commits/$H/check-runs?check_name=merge-gate" --jq '[.check_runs[]]|max_by(.started_at)|"\(.status) \(.conclusion)"'); echo "gate $g"; [ "$g" = "completed success" ] && break; sleep 30; done
mr=$(cd "$LEAD_WT" && node tools/pr-rules/merge-ready.mjs "$N" 2>&1); mrc=$?; echo "$mr" | tail -n 15
last=$(printf '%s\n' "$mr" | grep -v '^[[:space:]]*$' | tail -n 1)
# Fail closed: merge only on merge-ready's own final line. READY (exit 0) merges; NOT READY (exit 1) may still pass the
# superseded or twin-cancelled rule below; anything else (a crash, a usage error, no output) stops here.
if [ "$mrc" = 0 ] && [ "$last" = READY ]; then :
elif [ "$mrc" = 1 ] && [ "$last" = "NOT READY" ]; then
  # merge-checklist: a cancelled run counts when a newer run of the same name succeeded on the head (latest-per-name loop above is green)
  fails=$(printf '%s\n' "$mr" | grep '^FAIL'); other=$(printf '%s\n' "$fails" | grep -v -E '^FAIL CI: not green on [0-9a-f]+: (traceability=cancelled(, )?)+$')
  # PRC-02 superseded rule (lib ciOn acceptSuperseded, lead decision 2026-12-11): only CI failing, and CI OK under it
  sup=$(node "$LEAD_DIR/ci-sup.mjs" "$N" 2>&1); echo "$sup"
  if [ -n "$fails" ] && [ "$(printf '%s\n' "$fails" | wc -l)" = 1 ] && printf '%s\n' "$fails" | grep -q '^FAIL CI: not green' && printf '%s\n' "$sup" | grep -q "^$N OK "; then echo "SUPERSEDED accepted"
  elif [ -n "$fails" ] && [ -z "$other" ]; then echo "TWIN cancelled traceability accepted (newer success on head)"
  else echo "MERGE-READY NOT READY $H"; exit 1; fi
else echo "MERGE-READY FAILED (exit $mrc) $H"; exit 1; fi
for t in 1 2 3; do
  r=$(gh api -X PUT "repos/$GH_REPO/pulls/$N/merge" -f merge_method=squash -f sha="$H" -f commit_title="$(gh api "repos/$GH_REPO/pulls/$N" --jq .title) (#$N)" -f commit_message=$'Co-Authored-By: Claude '"$F"$'\nClaude-Session: '"$CLAUDE_SESSION_URL" --jq '"\(.merged) \(.sha)"' 2>&1)
  echo "$r"; echo "$r" | grep -q '^true' && exit 0; sleep 60
done
exit 1
