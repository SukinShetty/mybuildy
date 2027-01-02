#!/usr/bin/env node
// forge-loop/check.mjs: the Forge Loop System nightly check. Read-only: it never edits, commits, pushes or calls GitHub write APIs.
//
//   node forge-loop/check.mjs [--out forge-loop/out] [--skip-audit] [--skip-secrets]
//
// Checks:
//   advisories   npm audit --json (needs network access to the npm registry)
//   drift        SHA-256 of CI, release and packaging files vs forge-loop/baseline.json,
//                plus rules: release.yml runs only on v* tags; other workflows get no contents: write
//   licences     scripts/check-licences.mjs (the same check CI runs)
//   secrets      gitleaks on tracked files and untracked files git does not ignore; reviewed false positives live in forge-loop/gitleaks-reviewed.json
//   updates      electron-updater publish config, and the generated feed files when dist/ exists
//
// Writes <out>/report.json and <out>/report.md.
// Exit code: 0 clean, 1 findings, 2 a check could not run.

import { existsSync, rmSync, mkdirSync, mkdtempSync, copyFileSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  checkUpdaterConfig, checkUpdateFeedFiles, checkWorkflowRules, classifySecretHits,
  compareBaseline, countBySeverity, exitCodeFor, overallStatus, parseNpmAudit, sha256,
} from './check-lib.mjs'

const here = new URL('.', import.meta.url).pathname
const root = resolve(here, '..')
const args = process.argv.slice(2)
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback }
const outDir = resolve(root, opt('--out', 'forge-loop/out'))
const skipAudit = args.includes('--skip-audit')
const skipSecrets = args.includes('--skip-secrets')

const read = (p) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : null)
const run = (cmd, argv, extra = {}) => spawnSync(cmd, argv, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...extra })

function gitHead() {
  const r = run('git', ['rev-parse', 'HEAD'])
  return r.status === 0 ? r.stdout.trim() : null
}

function checkAdvisories() {
  if (skipAudit) return { name: 'advisories', status: 'skipped', detail: '--skip-audit' }
  const r = run('npm', ['audit', '--json', '--legacy-peer-deps'])
  let audit
  try { audit = JSON.parse(r.stdout) } catch { return { name: 'advisories', status: 'error', detail: `npm audit gave no JSON (exit ${r.status}): ${(r.stderr || '').slice(0, 300)}` } }
  if (audit.error) return { name: 'advisories', status: 'error', detail: JSON.stringify(audit.error).slice(0, 300) }
  let list
  try { list = parseNpmAudit(audit) } catch (e) { return { name: 'advisories', status: 'error', detail: String(e.message ?? e) } }
  return { name: 'advisories', status: list.length ? 'findings' : 'clean', counts: countBySeverity(list), items: list }
}

function workflowFiles() {
  const dir = join(root, '.github/workflows')
  if (!existsSync(dir)) return {}
  return Object.fromEntries(readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => [`.github/workflows/${f}`, read(`.github/workflows/${f}`)]))
}

function checkDrift() {
  const baselineText = read('forge-loop/baseline.json')
  if (baselineText == null) return { name: 'drift', status: 'error', detail: 'forge-loop/baseline.json is missing' }
  let baseline
  try { baseline = JSON.parse(baselineText) } catch { return { name: 'drift', status: 'error', detail: 'forge-loop/baseline.json is not valid JSON' } }
  const workflows = workflowFiles()
  const paths = new Set([...Object.keys(baseline.files ?? {}), ...Object.keys(workflows), 'package.json', 'package-lock.json'])
  const files = Object.fromEntries([...paths].map((p) => { const t = p in workflows ? workflows[p] : read(p); return [p, t == null ? null : sha256(t)] }))
  const drift = compareBaseline(baseline, files)
  const rules = checkWorkflowRules(workflows)
  const items = [...drift, ...rules]
  return { name: 'drift', status: items.length ? 'findings' : 'clean', baselineRecordedAt: baseline.recordedAt ?? null, items }
}

function checkLicences() {
  const r = run(process.execPath, ['scripts/check-licences.mjs'])
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim()
  if (r.status === 0) return { name: 'licences', status: 'clean', detail: text.split('\n').slice(-1)[0] }
  if (r.status === 1) return { name: 'licences', status: 'findings', detail: text.slice(-2000) }
  return { name: 'licences', status: 'error', detail: `check-licences exited ${r.status}: ${text.slice(-500)}` }
}

function findGitleaks() {
  if (process.env.GITLEAKS_BIN) return process.env.GITLEAKS_BIN
  const probe = spawnSync('gitleaks', ['version'], { encoding: 'utf8' })
  return probe.status === 0 ? 'gitleaks' : null
}

function scanSecrets(bin, reportPath) {
  const listed = run('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
  if (listed.status !== 0) return { error: 'could not list files with git ls-files' }
  const snapshot = mkdtempSync(join(tmpdir(), 'forge-loop-scan-'))
  try {
    for (const file of new Set(listed.stdout.split('\0').filter(Boolean))) {
      const src = join(root, file)
      let st
      try { st = lstatSync(src) } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue // deleted from the working tree
        throw e
      }
      if (!st.isFile()) continue // skip symlinks and submodules, as a default gitleaks scan does
      const dest = join(snapshot, file)
      mkdirSync(dirname(dest), { recursive: true })
      copyFileSync(src, dest)
    }
    return { result: run(bin, ['dir', '.', '--no-banner', '--redact', '-f', 'json', '-r', reportPath], { cwd: snapshot }) }
  } catch (e) {
    return { error: `could not prepare secret scan: ${String(e.message ?? e)}` }
  } finally {
    rmSync(snapshot, { recursive: true, force: true })
  }
}

function checkSecrets() {
  if (skipSecrets) return { name: 'secrets', status: 'skipped', detail: '--skip-secrets' }
  const bin = findGitleaks()
  if (!bin) return { name: 'secrets', status: 'error', detail: 'gitleaks not found (install it or set GITLEAKS_BIN)' }
  mkdirSync(outDir, { recursive: true })
  const reportPath = join(outDir, 'gitleaks.json')
  rmSync(reportPath, { force: true })
  const scan = scanSecrets(bin, reportPath)
  if (scan.error) return { name: 'secrets', status: 'error', detail: scan.error }
  const r = scan.result
  if (r.status !== 0 && r.status !== 1) return { name: 'secrets', status: 'error', detail: `gitleaks exited ${r.status}` }
  let hits = []
  try { hits = JSON.parse(readFileSync(reportPath, 'utf8')) } catch { return { name: 'secrets', status: 'error', detail: 'gitleaks report unreadable' } }
  const reviewedText = read('forge-loop/gitleaks-reviewed.json')
  const reviewed = reviewedText ? JSON.parse(reviewedText).reviewed : []
  const { reviewedHits, newHits } = classifySecretHits(hits, reviewed)
  const staleReviewed = reviewed.filter((x) => !reviewedHits.some((h) => h.fingerprint === x.fingerprint)).map((x) => x.fingerprint)
  return { name: 'secrets', status: newHits.length ? 'findings' : 'clean', newHits, reviewedFalsePositives: reviewedHits.length, staleReviewed }
}

function checkUpdates() {
  const pkg = JSON.parse(read('package.json'))
  const items = checkUpdaterConfig(pkg)
  const latest = read('dist/latest.yml')
  const appUpdate = read('dist/win-unpacked/resources/app-update.yml')
  items.push(...checkUpdateFeedFiles({ latestYml: latest, appUpdateYml: appUpdate }))
  const generated = latest != null || appUpdate != null
  return { name: 'updates', status: items.length ? 'findings' : 'clean', generatedFeedChecked: generated, items }
}

const checks = [checkAdvisories(), checkDrift(), checkLicences(), checkSecrets(), checkUpdates()]
const status = overallStatus(checks)
const report = {
  tool: 'forge-loop/check.mjs',
  schema: 1,
  commit: gitHead(),
  status,
  checks,
}
mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
writeFileSync(join(outDir, 'report.md'), toMarkdown(report))
console.log(`[forge-loop] ${status}: ` + checks.map((c) => `${c.name}=${c.status}`).join(' '))
console.log(`[forge-loop] report: ${join(outDir, 'report.json')}`)
process.exit(exitCodeFor(status))

function toMarkdown(rep) {
  const lines = [`# Forge Loop System check: ${rep.status}`, '', `Commit: \`${rep.commit ?? 'unknown'}\``, '']
  for (const c of rep.checks) {
    lines.push(`## ${c.name}: ${c.status}`)
    if (c.detail) lines.push('', c.detail)
    if (c.counts) lines.push('', Object.entries(c.counts).map(([k, v]) => `${k}: ${v}`).join(', '))
    for (const it of c.items ?? []) {
      if (c.name === 'advisories') lines.push(`- ${it.severity}: ${it.package}${it.direct ? ' (direct)' : ''} · fix: ${it.fixAvailable}${it.advisories.length ? ' · ' + it.advisories.map((a) => a.id).filter(Boolean).join(', ') : ''}`)
      else if (it.path) lines.push(`- ${it.kind}: \`${it.path}\``)
      else lines.push(`- ${it.rule}: ${it.detail}`)
    }
    for (const h of c.newHits ?? []) lines.push(`- new secret hit: \`${h.file}:${h.line}\` (${h.rule})`)
    if (c.name === 'secrets' && c.status !== 'error' && c.status !== 'skipped') lines.push(`- reviewed false positives still present: ${c.reviewedFalsePositives}`)
    if (c.name === 'updates') lines.push(`- generated feed files checked: ${c.generatedFeedChecked ? 'yes' : 'no (dist/ not built)'}`)
    lines.push('')
  }
  return lines.join('\n')
}
