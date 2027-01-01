# Design principles

1. **Sukin decides.** Merges, tags, releases, deploys, permission and spend changes wait for his explicit yes.
2. **Branches and draft PRs only.** Loop work lives on `factory/<date>-<slug>` branches.
3. **Deterministic checks first.** Scripts decide pass or fail; model judgement comes after, and never overrides a failed check.
4. **Proof with every change.** A fix PR carries a proof bundle (`proof-bundle.md`) that shows what ran and what did not.
5. **Smallest useful change.** One finding or one related group per PR.
6. **Read-only by default.** The check never edits, commits, pushes or calls write APIs.
7. **Fail loud.** A check that could not run is an error, not a pass.
8. **No secrets anywhere.** Not in code, prompts, logs, reports or memory. Reports list file and line only.
9. **Contracts in files.** Roles are defined by what they read and write, so any model or tool can fill a role.
10. **Record decisions.** Every accepted risk, baseline change and rejected PR gets a line in `decisions.tsv`.
11. **One writer per file area.** Parallel work is split into slices that do not share files; each slice has one builder on its own branch.
12. **Coordinate, don't build.** The coordinator splits and assigns work and never writes code or merges.
13. **Scale to the task.** Use the smallest team that fits, inside the budget cap; when the cap is hit, stop and report.
