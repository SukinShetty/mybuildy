import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
// @ts-expect-error — plain .mjs helper without type declarations
import * as lib from '../forge-loop/check-lib.mjs'

const root = resolve(__dirname, '..')
const readRepo = (p: string) => readFileSync(join(root, p), 'utf8')

describe('forge-loop check-lib', () => {
  it('parses npm audit output, sorts by severity and dedupes advisory ids', () => {
    const audit = {
      vulnerabilities: {
        a: { severity: 'moderate', isDirect: false, via: [{ url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', title: 'x' }], fixAvailable: true },
        b: { severity: 'critical', isDirect: true, via: [{ url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' }, { url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' }], fixAvailable: { name: 'b', version: '1.0.0', isSemVerMajor: true } },
        c: { severity: 'high', isDirect: false, via: ['b'], fixAvailable: false },
      },
    }
    const list = lib.parseNpmAudit(audit)
    expect(list.map((x: { package: string }) => x.package)).toEqual(['b', 'c', 'a'])
    expect(list[0].advisories).toHaveLength(1)
    expect(list[0].fixAvailable).toBe('b@1.0.0 (major)')
    expect(list[1].fixAvailable).toBe('none')
    expect(list[1].viaPackages).toEqual(['b'])
    expect(lib.countBySeverity(list)).toMatchObject({ critical: 1, high: 1, moderate: 1, low: 0 })
  })

  it('rejects audit output that is an error instead of a report', () => {
    expect(() => lib.parseNpmAudit({ error: { code: 'ENOLOCK' } })).toThrow()
  })

  it('reports changed, missing and untracked watched files', () => {
    const baseline = { files: { 'a.yml': 'h1', 'b.json': 'h2', 'c.mjs': 'h3' } }
    const drift = lib.compareBaseline(baseline, { 'a.yml': 'h1', 'b.json': 'changed', 'c.mjs': null, 'd.yml': 'h4' })
    expect(drift).toEqual([
      { path: 'b.json', kind: 'changed', expected: 'h2', actual: 'changed' },
      { path: 'c.mjs', kind: 'missing', expected: 'h3', actual: null },
      { path: 'd.yml', kind: 'untracked', expected: null, actual: 'h4' },
    ])
  })

  it('accepts the real workflows on main', () => {
    const wf = Object.fromEntries(['ci.yml', 'release.yml', 'mac-signed-build.yml'].map((f) => [`.github/workflows/${f}`, readRepo(`.github/workflows/${f}`)]))
    expect(lib.workflowTriggers(wf['.github/workflows/release.yml'])).toEqual(['push'])
    expect(lib.checkWorkflowRules(wf)).toEqual([])
  })

  it('flags a release workflow that also runs on branches or by hand', () => {
    const release = readRepo('.github/workflows/release.yml')
    const withBranch = release.replace("      - 'v*'", "      - 'v*'\n    branches: [main]")
    expect(lib.checkWorkflowRules({ '.github/workflows/release.yml': withBranch }).map((f: { rule: string }) => f.rule)).toContain('release-only-on-version-tags')
    const manual = release.replace('  push:\n    tags:', '  workflow_dispatch:\n  push:\n    tags:')
    expect(lib.checkWorkflowRules({ '.github/workflows/release.yml': manual }).map((f: { rule: string }) => f.rule)).toContain('release-only-on-version-tags')
    expect(lib.checkWorkflowRules({}).map((f: { rule: string }) => f.rule)).toContain('release-workflow-present')
  })

  it('flags another workflow that gains contents: write or runs on tags', () => {
    const ci = readRepo('.github/workflows/ci.yml')
    const writer = 'permissions:\n  contents: write\n' + ci
    expect(lib.checkWorkflowRules({ '.github/workflows/release.yml': readRepo('.github/workflows/release.yml'), '.github/workflows/ci.yml': writer }).map((f: { rule: string }) => f.rule)).toContain('non-release-workflow-read-only')
    const tagged = ci.replace('on:\n', "on:\n  push:\n    tags: ['v*']\n")
    const rules = lib.checkWorkflowRules({ '.github/workflows/release.yml': readRepo('.github/workflows/release.yml'), '.github/workflows/x.yml': tagged }).map((f: { rule: string }) => f.rule)
    expect(rules).toContain('only-release-runs-on-tags')
  })

  it('checks the updater publish config and generated feed files', () => {
    expect(lib.checkUpdaterConfig(JSON.parse(readRepo('package.json')))).toEqual([])
    const moved = { dependencies: {}, build: { publish: [{ provider: 'generic', url: 'https://example.com' }] } }
    expect(lib.checkUpdaterConfig(moved).map((f: { rule: string }) => f.rule)).toEqual(['publish-provider', 'publish-target', 'updater-dependency'])
    expect(lib.checkUpdateFeedFiles({ latestYml: null, appUpdateYml: null })).toEqual([])
    expect(lib.checkUpdateFeedFiles({ latestYml: 'path: MyBuildy-Setup-0.1.0.exe', appUpdateYml: 'provider: github\nrepo: mybuildy' })).toEqual([])
    expect(lib.checkUpdateFeedFiles({ latestYml: 'path: other.exe', appUpdateYml: 'provider: generic\nrepo: other' })).toHaveLength(3)
  })

  it('separates reviewed gitleaks hits from new ones and never carries the matched text', () => {
    const hits = [
      { Fingerprint: 'a.yml:generic-api-key:3', RuleID: 'generic-api-key', File: 'a.yml', StartLine: 3, Secret: 'REDACTED', Match: 'REDACTED' },
      { Fingerprint: 'b.ts:generic-api-key:9', RuleID: 'generic-api-key', File: 'b.ts', StartLine: 9, Secret: 'REDACTED', Match: 'REDACTED' },
    ]
    const r = lib.classifySecretHits(hits, [{ fingerprint: 'a.yml:generic-api-key:3' }])
    expect(r.reviewedHits.map((h: { file: string }) => h.file)).toEqual(['a.yml'])
    expect(r.newHits).toEqual([{ fingerprint: 'b.ts:generic-api-key:9', rule: 'generic-api-key', file: 'b.ts', line: 9 }])
    expect(JSON.stringify(r)).not.toContain('REDACTED')
  })

  it('maps status to exit codes: clean 0, findings 1, error 2', () => {
    expect(lib.overallStatus([{ status: 'clean' }, { status: 'skipped' }])).toBe('clean')
    expect(lib.overallStatus([{ status: 'clean' }, { status: 'findings' }])).toBe('findings')
    expect(lib.overallStatus([{ status: 'findings' }, { status: 'error' }])).toBe('error')
    expect([lib.exitCodeFor('clean'), lib.exitCodeFor('findings'), lib.exitCodeFor('error')]).toEqual([0, 1, 2])
  })

  it('keeps the committed baseline and reviewed list well formed', () => {
    const baseline = JSON.parse(readRepo('forge-loop/baseline.json'))
    for (const h of Object.values(baseline.files)) expect(h).toMatch(/^[0-9a-f]{64}$/)
    const reviewed = JSON.parse(readRepo('forge-loop/gitleaks-reviewed.json'))
    for (const r of reviewed.reviewed) expect(r.fingerprint).toMatch(/^.+:[\w-]+:\d+$/)
  })
})

describe('forge-loop check.mjs end to end (offline)', () => {
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'forge-loop-'))
    for (const p of ['forge-loop', '.github/workflows', 'scripts', 'src/main/ai']) mkdirSync(join(dir, p), { recursive: true })
    for (const p of ['forge-loop/check.mjs', 'forge-loop/check-lib.mjs', 'forge-loop/baseline.json', 'forge-loop/gitleaks-reviewed.json',
      '.github/workflows/ci.yml', '.github/workflows/release.yml', '.github/workflows/mac-signed-build.yml',
      'scripts/check-licences.mjs', 'scripts/licence-check-lib.mjs', 'electron.vite.config.ts', 'package.json', 'package-lock.json']) {
      cpSync(join(root, p), join(dir, p))
    }
    return dir
  }
  const runCheck = (dir: string, env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['forge-loop/check.mjs', '--skip-audit'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } })

  it('exits 2 when gitleaks is missing, and never reports secrets as clean', () => {
    const dir = fixture()
    try {
      const r = runCheck(dir, { GITLEAKS_BIN: join(dir, 'no-such-gitleaks'), PATH: dir })
      expect(r.status).toBe(2)
      const report = JSON.parse(readFileSync(join(dir, 'forge-loop/out/report.json'), 'utf8'))
      expect(report.status).toBe('error')
      expect(report.checks.find((c: { name: string }) => c.name === 'secrets').status).toBe('error')
      expect(report.checks.find((c: { name: string }) => c.name === 'advisories').status).toBe('skipped')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('reports drift and exits 1 when a watched file changes (fake gitleaks returns no hits)', () => {
    const dir = fixture()
    try {
      const fake = join(dir, 'fake-gitleaks')
      writeFileSync(fake, '#!/bin/sh\nfor a in "$@"; do if [ "$prev" = "-r" ]; then echo "[]" > "$a"; fi; prev="$a"; done\nexit 0\n')
      chmodSync(fake, 0o755)
      writeFileSync(join(dir, 'package.json'), readFileSync(join(dir, 'package.json'), 'utf8') + '\n')
      const r = runCheck(dir, { GITLEAKS_BIN: fake })
      expect(r.status).toBe(1)
      const report = JSON.parse(readFileSync(join(dir, 'forge-loop/out/report.json'), 'utf8'))
      const drift = report.checks.find((c: { name: string }) => c.name === 'drift')
      expect(drift.status).toBe('findings')
      expect(drift.items).toEqual([expect.objectContaining({ path: 'package.json', kind: 'changed' })])
      expect(readFileSync(join(dir, 'forge-loop/out/report.md'), 'utf8')).toContain('# Forge Loop System check: findings')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

  it('reports a new gitleaks hit and exits 1', () => {
    const dir = fixture()
    try {
      const fake = join(dir, 'fake-gitleaks')
      writeFileSync(fake, '#!/bin/sh\nfor a in "$@"; do if [ "$prev" = "-r" ]; then echo \'[{"Fingerprint":"src/new.ts:generic-api-key:4","RuleID":"generic-api-key","File":"src/new.ts","StartLine":4}]\' > "$a"; fi; prev="$a"; done\nexit 1\n')
      chmodSync(fake, 0o755)
      const r = runCheck(dir, { GITLEAKS_BIN: fake })
      expect(r.status).toBe(1)
      const report = JSON.parse(readFileSync(join(dir, 'forge-loop/out/report.json'), 'utf8'))
      expect(report.checks.find((c: { name: string }) => c.name === 'secrets').newHits).toHaveLength(1)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
