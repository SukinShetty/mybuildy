import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, cpSync, rmSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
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
  const watched = ['.github/workflows/ci.yml', '.github/workflows/release.yml', 'electron.vite.config.ts', 'package.json', 'package-lock.json', 'scripts/check-licences.mjs']

  function put(dir: string, p: string, content: string) {
    mkdirSync(dirname(join(dir, p)), { recursive: true })
    writeFileSync(join(dir, p), content)
  }

  function fixture() {
    const base = mkdtempSync(join(tmpdir(), 'forge-loop-'))
    const dir = join(base, 'repo')
    mkdirSync(dir)
    for (const p of ['forge-loop/check.mjs', 'forge-loop/check-lib.mjs', 'scripts/check-licences.mjs', 'scripts/licence-check-lib.mjs']) {
      mkdirSync(dirname(join(dir, p)), { recursive: true })
      cpSync(join(root, p), join(dir, p))
    }
    put(dir, '.gitignore', 'out/\ndist/\nnode_modules/\nforge-loop/out/\n')
    put(dir, '.github/workflows/ci.yml', "name: CI\n\non:\n  push:\n    branches: [main]\n\npermissions:\n  contents: read\n\njobs: {}\n")
    put(dir, '.github/workflows/release.yml', "name: Release\n\non:\n  push:\n    tags:\n      - 'v*'\n\npermissions:\n  contents: write\n\njobs: {}\n")
    put(dir, 'electron.vite.config.ts', "const aliases = {\n  phonemizer: resolve(__dirname, 'src/main/phonemizer-stub.ts'),\n  sharp: resolve(__dirname, 'src/main/sharp-stub.ts'),\n}\n")
    put(dir, 'package.json', JSON.stringify({
      name: 'fixture',
      version: '0.0.0',
      dependencies: { 'electron-updater': '1.0.0' },
      build: { publish: [{ provider: 'github', owner: 'SukinShetty', repo: 'mybuildy' }] },
    }, null, 2) + '\n')
    put(dir, 'package-lock.json', JSON.stringify({
      name: 'fixture',
      lockfileVersion: 3,
      packages: {
        '': { name: 'fixture', version: '0.0.0', dependencies: { 'electron-updater': '1.0.0' } },
        'node_modules/electron-updater': { version: '1.0.0', license: 'MIT' },
      },
    }, null, 2) + '\n')
    put(dir, 'THIRD_PARTY_NOTICES.md', '### electron-updater@1.0.0 — MIT\n')
    const files = Object.fromEntries(watched.map((p) => [p, createHash('sha256').update(readFileSync(join(dir, p), 'utf8')).digest('hex')]))
    put(dir, 'forge-loop/baseline.json', JSON.stringify({ recordedAt: '2027-01-01', files }, null, 2) + '\n')
    put(dir, 'forge-loop/gitleaks-reviewed.json', JSON.stringify({ reviewed: [] }) + '\n')
    const init = spawnSync('git', ['init', '-q'], { cwd: dir, encoding: 'utf8' })
    if (init.status !== 0) throw new Error('git init failed: ' + init.stderr)
    const add = spawnSync('git', ['add', '.'], { cwd: dir, encoding: 'utf8' })
    if (add.status !== 0) throw new Error('git add failed: ' + add.stderr)
    return dir
  }

  const cleanup = (dir: string) => rmSync(dirname(dir), { recursive: true, force: true })
  const runCheck = (dir: string, env: Record<string, string> = {}) =>
    spawnSync(process.execPath, ['forge-loop/check.mjs', '--skip-audit'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } })
  const reportOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'forge-loop/out/report.json'), 'utf8'))
  const checkOf = (dir: string, name: string) => reportOf(dir).checks.find((c: { name: string }) => c.name === name)

  function fakeGitleaks(dir: string, output?: object[]) {
    const fake = join(dirname(dir), 'fake-gitleaks')
    // With no fixed output, scan whatever directory the check passes to it and
    // report files containing the fixture marker.
    const script = [
      '#!' + process.execPath,
      "const fs = require('fs'), path = require('path');",
      'const args = process.argv.slice(2);',
      'const fixed = ' + JSON.stringify(output ?? null) + ';',
      'const target = path.resolve(args[1]);',
      'const hits = fixed || [];',
      'function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) { const lines = fs.readFileSync(p, "utf8").split("\\n"); const i = lines.findIndex((l) => l.includes("FIXTURE_" + "LEAK")); if (i >= 0) { const f = path.relative(target, p).split(path.sep).join("/"); hits.push({ Fingerprint: f + ":generic-api-key:" + (i + 1), RuleID: "generic-api-key", File: f, StartLine: i + 1 }); } } } }',
      'if (!fixed) walk(target);',
      "fs.writeFileSync(args[args.indexOf('-r') + 1], JSON.stringify(hits));",
      'process.exit(hits.length ? 1 : 0);',
    ].join('\n')
    writeFileSync(fake, script + '\n')
    chmodSync(fake, 0o755)
    return fake
  }

  it('exits 2 when gitleaks is missing, and never reports secrets as clean', () => {
    const dir = fixture()
    try {
      const r = runCheck(dir, { GITLEAKS_BIN: join(dir, 'no-such-gitleaks') })
      expect(r.status).toBe(2)
      const report = reportOf(dir)
      expect(report.status).toBe('error')
      expect(checkOf(dir, 'secrets').status).toBe('error')
      expect(checkOf(dir, 'advisories').status).toBe('skipped')
    } finally { cleanup(dir) }
  })

  it('is clean and exits 0 when the fixture files match the fixture baseline', () => {
    const dir = fixture()
    try {
      const r = runCheck(dir, { GITLEAKS_BIN: fakeGitleaks(dir) })
      expect(r.stderr).toBe('')
      expect(checkOf(dir, 'drift')).toMatchObject({ status: 'clean', items: [] })
      expect(reportOf(dir).status).toBe('clean')
      expect(r.status).toBe(0)
    } finally { cleanup(dir) }
  })

  it.each(['package-lock.json', 'package.json'])('reports drift and exits 1 when fixture %s changes', (file) => {
    const dir = fixture()
    try {
      put(dir, file, readFileSync(join(dir, file), 'utf8') + '\n')
      const r = runCheck(dir, { GITLEAKS_BIN: fakeGitleaks(dir) })
      expect(r.status).toBe(1)
      const drift = checkOf(dir, 'drift')
      expect(drift.status).toBe('findings')
      expect(drift.items).toEqual([expect.objectContaining({ path: file, kind: 'changed' })])
      expect(readFileSync(join(dir, 'forge-loop/out/report.md'), 'utf8')).toContain('# Forge Loop System check: findings')
    } finally { cleanup(dir) }
  })

  it('reports a new gitleaks hit and exits 1', () => {
    const dir = fixture()
    try {
      const fake = fakeGitleaks(dir, [{ Fingerprint: 'src/new.ts:generic-api-key:4', RuleID: 'generic-api-key', File: 'src/new.ts', StartLine: 4 }])
      const r = runCheck(dir, { GITLEAKS_BIN: fake })
      expect(r.status).toBe(1)
      expect(checkOf(dir, 'secrets').newHits).toHaveLength(1)
    } finally { cleanup(dir) }
  })

  it('skips git-ignored build output but still finds secrets in tracked and new source files', () => {
    const dir = fixture()
    try {
      const marker = 'FIXTURE_' + 'LEAK\n'
      for (const p of ['out/main/app-index.js', 'dist/app.js', 'node_modules/pkg/index.js']) put(dir, p, marker)
      const fake = fakeGitleaks(dir)
      const clean = runCheck(dir, { GITLEAKS_BIN: fake })
      expect(checkOf(dir, 'secrets')).toMatchObject({ status: 'clean', newHits: [] })
      expect(clean.status).toBe(0)

      // A second run must not report anything from the previous run's output either.
      put(dir, 'forge-loop/out/leftover.txt', marker)
      put(dir, 'THIRD_PARTY_NOTICES.md', readFileSync(join(dir, 'THIRD_PARTY_NOTICES.md'), 'utf8') + marker)
      put(dir, 'src/new-untracked.ts', marker)
      const found = runCheck(dir, { GITLEAKS_BIN: fake })
      expect(found.status).toBe(1)
      expect(checkOf(dir, 'secrets').newHits.map((h: { fingerprint: string }) => h.fingerprint).sort()).toEqual([
        'THIRD_PARTY_NOTICES.md:generic-api-key:2',
        'src/new-untracked.ts:generic-api-key:1',
      ])
    } finally { cleanup(dir) }
  })

  it('reports a secrets error when git cannot list the files', () => {
    const dir = fixture()
    try {
      rmSync(join(dir, '.git'), { recursive: true, force: true })
      const r = runCheck(dir, { GITLEAKS_BIN: fakeGitleaks(dir), GIT_CEILING_DIRECTORIES: dirname(dir) })
      expect(r.status).toBe(2)
      expect(checkOf(dir, 'secrets').status).toBe('error')
    } finally { cleanup(dir) }
  })
})
