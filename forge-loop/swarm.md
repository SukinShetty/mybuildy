# Swarm: Forge Loop System

How the Forge Loop System splits one goal across several agents without two agents editing the same files.

## Coordinator

1. Reads the goal or PRD, `goals.md`, `principles.md`, `decisions.tsv`, and the latest check report.
2. Splits the work into **non-overlapping slices**. A slice is a set of files (a file area) plus the behaviour it owns. Two slices never list the same file. Shared files (for example `package.json`, `package-lock.json`, shared types) belong to exactly one slice, or are changed by the coordinator's integration step after the slices land as draft PRs.
3. Writes one brief per slice with TASK / OUTPUT / TOOLS / BOUNDARY / DONE WHEN (`brief-template.md`). BOUNDARY lists the files the slice may change.
4. Assigns work by responsibility: read-only questions to the swarm, each slice to one builder, each finished branch to a verifier.
5. Never writes code, never pushes, never opens or merges PRs itself, and never approves its own plan as verified.
6. Collects results, checks that slices did not touch files outside their BOUNDARY (`git diff --name-only origin/main...HEAD`), and writes the morning report.

## Read-only swarm

- Runs in parallel for research, code reading, review and test runs.
- Writes findings notes only. No branches, commits, pushes or PRs.
- Test runs happen in a scratch copy or worktree, never on a builder's branch.

## Builders

- One builder per file area, each on its own branch `factory/<date>-<slug>`.
- A builder changes only files listed in its brief's BOUNDARY. If it needs another file, it stops and asks the coordinator to re-slice.
- Output is a draft PR with a proof bundle (`proof-bundle.md`).

## Verifiers

- Independent and fresh-context: a verifier did not build the change and gets only the brief, the diff, and the logs.
- Re-runs the checks itself rather than trusting the builder's report.
- Verdict: approve or changes requested, with reasons. One re-review cycle per PR.

## Team size and budget

| Task size | Team |
|---|---|
| One finding, one file area | Coordinator + 1 builder + 1 verifier |
| Several independent file areas | Coordinator + up to 1 swarm reader + 1 builder per area + 1 verifier per branch |
| Unclear goal or design change | Coordinator + read-only swarm only; stop and ask Sukin before building |

- Default cap per run: at most 6 agents in total, at most 3 builder branches / draft PRs, at most 2 fix attempts per slice, at most 1 re-review per PR, at most 90 minutes. Sukin can change these.
- When a cap is hit, or slices overlap, or a verifier rejects twice: stop new work, keep what is pushed, and report what is left and why.
