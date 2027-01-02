# Forge Loop System

The Forge Loop System is the small in-repo harness for Sukin's nightly maintenance loop on MyBuildy. It checks the repo, and any fix it proposes arrives as a draft pull request on a `factory/*` branch with a proof bundle attached. It never merges, tags, releases, deploys, or changes settings.

## Files

| File | What it is |
|---|---|
| `goals.md` | What MyBuildy is for and what the loop protects |
| `principles.md` | Design principles every role follows |
| `roles.md` | Roles, what each reads and writes, and its gate |
| `swarm.md` | Coordinator and swarm rules: slices, branches, verifiers, team size, budget |
| `decisions.tsv` | Append-only decisions log |
| `brief-template.md` | Task brief: TASK / OUTPUT / TOOLS / BOUNDARY / DONE WHEN |
| `proof-bundle.md` | What every fix PR must attach |
| `check.mjs`, `check-lib.mjs` | The deterministic nightly check |
| `baseline.json` | SHA-256 of CI, release and packaging files, for drift |
| `gitleaks-reviewed.json` | gitleaks hits reviewed and judged not to be secrets |
| `record-baseline.mjs` | Prints a new baseline; never writes it |

## Run the check

```bash
npm ci --legacy-peer-deps
GITLEAKS_BIN=/path/to/gitleaks node forge-loop/check.mjs
```

It writes `forge-loop/out/report.json` and `report.md` (git-ignored). Exit code: 0 clean, 1 findings, 2 a check could not run. `--skip-audit` and `--skip-secrets` exist for offline runs; a skipped check is reported as skipped, never as clean.

| Check | How | Finding when |
|---|---|---|
| advisories | `npm audit --json` | any advisory |
| drift | SHA-256 vs `baseline.json`; rules on workflow triggers and permissions | a watched file changed, was added or removed; `release.yml` runs on anything but `v*` tags; another workflow gets `contents: write` or runs on tags |
| licences | `scripts/check-licences.mjs` | the licence check fails |
| secrets | `gitleaks dir` on tracked files and untracked files git does not ignore (copies them to a temporary folder; git-ignored build output such as `out/`, `dist/` and `node_modules/` is not scanned) | a hit not in `gitleaks-reviewed.json` |
| updates | `build.publish` in package.json; `dist/latest.yml` and `app-update.yml` when `dist/` exists | provider or repo changed, electron-updater missing, feed files wrong |

No GitHub Actions workflow is added. The check runs from the scheduled routine.
