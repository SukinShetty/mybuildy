# Roles: Forge Loop System

| Role | Reads | Writes | Gate |
|---|---|---|---|
| Sukin (owner) | Morning report, proof bundles, draft PRs | Decisions, approvals, goal or PRD | Approves every merge, tag, release, deploy, permission change, baseline or reviewed-list change |
| Coordinator | Goal or PRD, `goals.md`, `principles.md`, `decisions.tsv`, Intake report, swarm findings | Slice plan, one brief per slice (`brief-template.md`), assignments, team size and budget for the run | Never writes code, never pushes, never merges. Design changes wait for Sukin |
| Intake | `main`, `forge-loop/check.mjs` output | `report.json`, `report.md`, list of findings | Read-only |
| Planner | Intake report, `goals.md`, `principles.md`, `decisions.tsv` | One brief per fixable finding (`brief-template.md`) | Design changes wait for Sukin. For swarm runs the Coordinator does this |
| Swarm (read-only) | Repo, docs, advisories, CI output, PR diffs | Findings notes only, one file per swarm member outside the repo or in the run folder | Read-only: no branches, commits, pushes or PRs. Runs research, code reading, review and test tasks in parallel |
| Builder | Its brief, its slice of the repo | One branch `factory/<date>-<slug>` for its file area, draft PR | One builder per file area; branch only; no tags, releases, deploys, force-push |
| Checker (verifier) | PR diff, brief, CI output, proof bundle | Review verdict and proof bundle review | Fresh context: did not write the fix and did not see the builder's reasoning; blocks on any failed or missing check |
| Recorder | Every step | `decisions.tsv` lines, run log, budget use | Log is append-only |
| Coach | Run logs, repeated findings, rejected PRs | Proposed changes to checks or contracts | Sukin approves edits |

One agent may fill several roles in one run, but a Checker must be a fresh review that did not write the fix, and the Coordinator never builds. Swarm rules are in `swarm.md`.
