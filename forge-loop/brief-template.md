# Brief: <short title>

TASK
<One finding or change, named precisely: package, file, advisory id.>

OUTPUT
<What the branch and draft PR must contain, including the proof bundle.>

TOOLS
<Commands and checks allowed, e.g. npm, vitest, forge-loop/check.mjs, gitleaks.>

BOUNDARY
- Branch `factory/<date>-<slug>` only. Draft PR only.
- No merge, tag, release, deploy, force-push, settings or permission change.
- Do not edit `.github/workflows/release.yml`, `forge-loop/baseline.json` or `forge-loop/gitleaks-reviewed.json` unless the brief says so.
- No secrets in code, logs or the PR.
- Budget: <max attempts / time>.

DONE WHEN
- <Observable checks, e.g. advisory gone from report.json, npm test passes, licence check passes, secret scan clean.>
- Proof bundle attached to the PR.
- Checker, in a fresh review, approved.
