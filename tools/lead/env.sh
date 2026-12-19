# Sourced by the tools/lead scripts (not run by itself). Config only; every value has a default or a clear failure.
# LEAD_DIR: this folder; LEAD_REPO_ROOT: the checkout the scripts live in (from the script location, never a fixed path).
LEAD_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LEAD_REPO_ROOT="$(cd "$LEAD_DIR/../.." && pwd)"
GH_REPO="${GH_REPO:-minakovval/Willowsum}"
# Worktree on origin/main used by merge-ready and sync confirmation: git worktree add --detach "$LEAD_WT" origin/main
LEAD_WT="${LEAD_WT:-${TMPDIR:-/tmp}/willowsum-lead-wt}"
LEAD_LOG_DIR="${LEAD_LOG_DIR:-${TMPDIR:-/tmp}/willowsum-lead-logs}"
export GH_REPO LEAD_WT LEAD_LOG_DIR
# need_pr N: N is a PR number (digits only), else exit 2; it goes into API paths, log paths and regexes.
need_pr() { [[ ${1:-} =~ ^[1-9][0-9]*$ ]] || { echo "not a PR number: ${1:-}"; exit 2; }; }
need_wt() { [ -d "$LEAD_WT" ] || { echo "LEAD_WT=$LEAD_WT is not a directory: git worktree add --detach \"\$LEAD_WT\" origin/main"; exit 1; }; }
