# Proof: factory/2027-01-02-dependency-advisories

Finding: 13 npm advisories with a non-breaking fix on main 982e9f3 (from check-before.json): vite (critical), cross-spawn (critical), body-parser, js-yaml, tar, undici (high), hono, @hono/node-server, fast-uri, qs, ip-address, vitest, @vitest/mocker (moderate)
Brief: brief.md in this folder
Commit: 7a431a50df6149f868b89913e7ee92bc7ac5a3d5 (fix); proof bundle in the next commit

## Change
`npm audit fix --legacy-peer-deps` (no --force) updated package-lock.json only; package.json unchanged. THIRD_PARTY_NOTICES.md regenerated with `node scripts/check-licences.mjs --write-notices` (13 version bumps). No major changes: electron stays 44.11.1; electron-builder 26.17.0 -> 26.18.1, electron-updater 6.8.11 -> 6.8.12.
Diff summary:
```
 THIRD_PARTY_NOTICES.md | 588 ++++++++++++++++++++++++-------------------------
 package-lock.json      | 421 ++++++++++++++++++-----------------
 2 files changed, 511 insertions(+), 498 deletions(-)
```

## Tests run (Node 22.12.0, Linux, 2 Jan 2027 IST)
| Command | Result | Log |
|---|---|---|
| npm run typecheck | pass | tests.log |
| npm test | 899 passed, 1 failed, 9 skipped (failure is the Forge Loop harness test, see note) | tests.log |
| node scripts/check-licences.mjs | pass (after --write-notices) | tests.log |
| npm run build | pass | tests.log |
| node forge-loop/check.mjs | advisories=findings (reduced), drift=findings (package-lock.json, expected), licences=clean, secrets=clean, updates=clean | check-after.json |

Note: forge-loop/ and scripts/forge-loop-check.test.ts are not on main yet; they were copied untracked from factory/forge-loop-setup (PR #27). The one failing test ("reports drift and exits 1 when a watched file changes") compares against baseline.json hashes of the real package-lock.json, so any lockfile update trips it. It passes 13/13 on main's lockfile. The repo's own suite (without the harness test) passes.

## Licence and secret results
- Licence check: OK, 174 shipped packages, no GPL/AGPL/LGPL/non-commercial/unknown
- gitleaks on the diff (origin/main..HEAD): new hits: 0
- gitleaks on the tree (check.mjs secrets): clean (10 reviewed false positives). A run with git-ignored build output out/ present flagged out/main/app-index.js (bundled code referencing a key field name, not a value); not in the diff.

## Finding status
- Before: 25 advisories (2 critical, 9 high, 14 moderate)
- After: 13 (0 critical, 6 high, 7 moderate). Gone: vite, cross-spawn, body-parser, js-yaml, undici, hono, @hono/node-server, fast-uri, qs, ip-address, vitest, @vitest/mocker. Reduced but still open: tar (7.5.24; full fix needs tar 8.x via app-builder-lib/onnxruntime-node). Still open, no non-breaking fix: zod, nemp-mcp-server, @huggingface/transformers, kokoro-js, sharp, electron-builder chain, electron-updater/semver.
- Drift: package-lock.json hash differs from forge-loop/baseline.json, caused by this update. Baseline not changed here; refresh it by reviewed PR after merge.

## CI
pending at PR creation

## Not tested
Packaged installers (mac dmg, Windows exe), signing, auto-update against the live feed, macOS/Windows runtime, live voice/mic. CI runs on the PR.

## Review
Checker (fresh review, did not write the fix): APPROVE, 2 Jan 2027 IST. See review-verdict.md.
