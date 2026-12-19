#!/bin/bash
# usage: go2.sh N SHA — wait checks, ready, rerun failed/cancelled merge-gate runs one at a time, merge
set -u
. "$(dirname "${BASH_SOURCE[0]}")/env.sh"
N=${1:?usage: go2.sh N SHA}; H=${2:?usage: go2.sh N SHA}; need_pr "$N"
[[ $H =~ ^[0-9a-f]{40}$ ]] || { echo "not a commit SHA: $H"; exit 2; }
for i in $(seq 1 120); do [ "$(gh api "repos/$GH_REPO/commits/$H/check-runs?per_page=100" --jq '[.check_runs[]|select(.status!="completed")]|length')" = 0 ] && break; sleep 30; done
R="repos/$GH_REPO/actions/runs?head_sha=$H&per_page=50"
w(){ sleep 30; for i in $(seq 1 60); do [ "$(gh api "$R" --jq '[.workflow_runs[]|select(.name|test("erge"))|select(.status!="completed")]|length')" = 0 ] && break; sleep 20; done; }
w; gh api -X POST "repos/$GH_REPO/pulls/$N/ccr/ready_for_review" >/dev/null; w
for id in $(gh api "$R" --jq '.workflow_runs[]|select(.name|test("erge"))|select(.conclusion=="cancelled" or .conclusion=="failure")|.id'); do gh api -X POST "repos/$GH_REPO/actions/runs/$id/rerun" >/dev/null && echo rerun "$id"; w; done
bash "$LEAD_DIR/ml.sh" "$N"
