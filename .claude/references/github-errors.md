# GitHub errors: retry and check before reposting

**Створено:** 2026-11-13 · **Оновлено:** 2026-12-18

Read when a GitHub call fails with 502, 503 or «token store unavailable».

Retry with backoff (about 10 s, 30 s, then 90 s; at most 3 retries), then report the failure instead of looping. Before
retrying a call that is not idempotent — posting a review, a comment or an issue, opening a PR — check whether the
first attempt landed: the PR's reviews (`gh api repos/{owner}/{repo}/pulls/<n>/reviews`), its comments
(`gh api repos/{owner}/{repo}/issues/<n>/comments`), the issues (`gh api 'repos/{owner}/{repo}/issues?state=open&creator=<you>'`)
or the open PRs of the branch (`gh api 'repos/{owner}/{repo}/pulls?head=<owner>:<branch>'`); post again only when your
text or head SHA is not there. A PATCH of a PR body, adding labels and `git push` (never `--force`) are idempotent:
retry them as they are. The lead checks a merge before retrying it (`gh api repos/{owner}/{repo}/pulls/<n> --jq .merged`)
and retries unsubscribing as it is.
