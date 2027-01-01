# Brief: non-breaking dependency security updates (2027-01-02)

TASK
Clear the npm advisories on SukinShetty/mybuildy main (982e9f3) that npm audit marks "fixAvailable: non-breaking update": vite (critical), cross-spawn (critical), body-parser (high), js-yaml (high), tar (high), undici (high), hono, @hono/node-server, fast-uri, qs, ip-address, vitest, @vitest/mocker (moderate). They share one lockfile, so one slice.

OUTPUT
Branch factory/2027-01-02-dependency-advisories with the lockfile update from npm audit fix --legacy-peer-deps (no --force) and THIRD_PARTY_NOTICES.md regenerated via node scripts/check-licences.mjs --write-notices. Draft PR with proof bundle.

TOOLS
npm, vitest, scripts/check-licences.mjs, forge-loop/check.mjs, gitleaks.

BOUNDARY
- Files allowed: package-lock.json, package.json (only if npm changes it), THIRD_PARTY_NOTICES.md, forge-loop/proofs/<branch>/ (proof bundle).
- No Electron, electron-builder or electron-updater major change. No major upgrade or downgrade of anything.
- Branch factory/2027-01-02-dependency-advisories only. Draft PR only. No merge, tag, release, deploy, force-push, settings or permission change.
- Do not edit .github/workflows/*, forge-loop/baseline.json or forge-loop/gitleaks-reviewed.json.
- No secrets in code, logs or the PR.
- Budget: 2 attempts, within the 90 min nightly cap.

DONE WHEN
- Targeted advisories gone or reduced in check-after; no check worse than check-before except expected drift in package-lock.json caused by the update itself.
- npm run typecheck, npm test, node scripts/check-licences.mjs, npm run build pass.
- gitleaks on origin/main..HEAD: no leaks.
- Proof bundle attached; fresh-context checker approved.
