# Proof bundle

Every fix PR attaches this as a folder of files committed under `forge-loop/proofs/<branch>/` or pasted into the PR description. Fill every field. Write "not run" rather than leaving a blank, and say why.

```
proof/
  summary.md      the template below
  tests.log       full output of each test command
  check-before.json   forge-loop/out/report.json on main before the fix
  check-after.json    forge-loop/out/report.json on the branch after the fix
  diff-stat.txt   git diff --stat origin/main...HEAD
```

## summary.md template

```markdown
# Proof: <branch>

Finding: <id / package / file, from check-before.json>
Brief: <link or pasted brief>
Commit: <sha>

## Change
<What changed and why, in 2-4 lines.>
Diff summary:
<git diff --stat output>

## Tests run
| Command | Result | Log |
|---|---|---|
| npm run typecheck | pass/fail | tests.log |
| npm test | <n passed / n failed> | tests.log |
| node scripts/check-licences.mjs | pass/fail | tests.log |
| node forge-loop/check.mjs | <status per check> | check-after.json |

## Licence and secret results
- Licence check: <result line>
- gitleaks on the diff: <new hits: n>
- gitleaks on the tree (check.mjs secrets): <clean / findings>

## Finding status
- Before: <e.g. vite critical, fix available>
- After: <e.g. gone>

## CI
<PR CI result per job, or "pending">

## Not tested
<e.g. packaged installer, macOS, live voice>

## Review
Checker (fresh review, did not write the fix): <approve / changes requested>, <date IST>
```
