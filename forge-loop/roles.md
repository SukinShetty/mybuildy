# Roles

| Role | Reads | Writes | Gate |
|---|---|---|---|
| Sukin (owner) | Morning report, proof bundles, draft PRs | Decisions, approvals | Approves every merge, tag, release, deploy, permission change, baseline or reviewed-list change |
| Intake | `main`, `forge-loop/check.mjs` output | `report.json`, `report.md`, list of findings | Read-only |
| Planner | Intake report, `goals.md`, `principles.md`, `decisions.tsv` | One brief per fixable finding (`brief-template.md`) | Design changes wait for Sukin |
| Builder | Brief, repo | Branch `factory/<date>-<slug>`, draft PR | Branch only; no tags, releases, deploys, force-push |
| Checker | PR diff, brief, CI output, proof bundle | Review verdict and proof bundle review | Independent of Builder; blocks on any failed or missing check |
| Recorder | Every step | `decisions.tsv` lines, run log, budget use | Log is append-only |
| Coach | Run logs, repeated findings, rejected PRs | Proposed changes to checks or contracts | Sukin approves edits |

One agent may fill several roles in one run, but Checker must be a fresh review that did not write the fix.
