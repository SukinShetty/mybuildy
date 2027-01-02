// forge-loop/check-lib.mjs: pure helpers for the Forge Loop System nightly check.
// No network, no git, no child processes here, so the tests can drive them directly.

import { createHash } from 'node:crypto'

export const SEVERITY_ORDER = ['info', 'low', 'moderate', 'high', 'critical']

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

/** Turn `npm audit --json` output into a flat, sorted list of advisories. */
export function parseNpmAudit(audit) {
  if (!audit || typeof audit !== 'object' || !audit.vulnerabilities) {
    throw new Error('npm audit output has no "vulnerabilities" field')
  }
  const vulns = audit.vulnerabilities
  const out = []
  for (const [name, v] of Object.entries(vulns)) {
    const advisories = (v.via ?? []).filter((x) => typeof x === 'object')
    const viaPackages = (v.via ?? []).filter((x) => typeof x === 'string')
    const fix = v.fixAvailable
    out.push({
      package: name,
      severity: v.severity,
      direct: Boolean(v.isDirect),
      range: v.range ?? null,
      advisories: dedupe(advisories.map((a) => ({ id: ghsaId(a.url), title: a.title ?? null, url: a.url ?? null, severity: a.severity ?? null }))),
      viaPackages,
      fixAvailable: fix === true ? 'non-breaking update' : fix && typeof fix === 'object' ? `${fix.name}@${fix.version}${fix.isSemVerMajor ? ' (major)' : ''}` : 'none',
    })
  }
  out.sort((a, b) => SEVERITY_ORDER.indexOf(b.severity) - SEVERITY_ORDER.indexOf(a.severity) || a.package.localeCompare(b.package))
  return out
}

function dedupe(list) {
  const seen = new Set()
  return list.filter((a) => { const k = a.id ?? a.title; if (seen.has(k)) return false; seen.add(k); return true })
}

function ghsaId(url) {
  const m = typeof url === 'string' ? url.match(/GHSA-[0-9a-z-]+/i) : null
  return m ? m[0] : null
}

export function countBySeverity(advisories) {
  const counts = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0]))
  for (const a of advisories) counts[a.severity] = (counts[a.severity] ?? 0) + 1
  return counts
}

/**
 * Compare current file hashes with the recorded baseline.
 * files: { path: sha256 | null }  (null = file missing)
 */
export function compareBaseline(baseline, files) {
  const findings = []
  const known = baseline.files ?? {}
  for (const [path, expected] of Object.entries(known)) {
    const actual = files[path]
    if (actual == null) findings.push({ path, kind: 'missing', expected, actual: null })
    else if (actual !== expected) findings.push({ path, kind: 'changed', expected, actual })
  }
  for (const path of Object.keys(files)) {
    if (!(path in known)) findings.push({ path, kind: 'untracked', expected: null, actual: files[path] })
  }
  return findings.sort((a, b) => a.path.localeCompare(b.path))
}

/** Top-level keys of a workflow's `on:` block (block style, as used in this repo). */
export function workflowTriggers(text) {
  const lines = text.split('\n')
  const i = lines.findIndex((l) => /^(['"]?on['"]?):/.test(l))
  if (i < 0) return []
  const inline = lines[i].replace(/^(['"]?on['"]?):/, '').trim()
  if (inline && !inline.startsWith('#')) return inline.replace(/[[\]{}]/g, '').split(',').map((s) => s.trim()).filter(Boolean)
  const keys = []
  for (const l of lines.slice(i + 1)) {
    if (/^\S/.test(l)) break
    const m = l.match(/^ {2}(['"]?[\w_]+['"]?):/)
    if (m) keys.push(m[1].replace(/['"]/g, ''))
  }
  return keys
}

/** Rules that protect releases: checked on the workflow text itself. */
export function checkWorkflowRules(workflows) {
  const findings = []
  const releasePath = '.github/workflows/release.yml'
  const release = workflows[releasePath]
  if (release == null) {
    findings.push({ rule: 'release-workflow-present', detail: 'release.yml is missing' })
  } else {
    const triggers = workflowTriggers(release)
    if (triggers.length !== 1 || triggers[0] !== 'push' || !/^\s*tags:\s*\n\s*-\s*['"]?v\*['"]?\s*$/m.test(release.split(/^jobs:/m)[0]) || /^\s*branches(-ignore)?:/m.test(release.split(/^jobs:/m)[0])) {
      findings.push({ rule: 'release-only-on-version-tags', detail: `release.yml triggers are [${triggers.join(', ')}]; expected only push of v* tags` })
    }
  }
  for (const [path, text] of Object.entries(workflows)) {
    if (text == null || path === releasePath) continue
    if (/^\s*contents:\s*write\s*$/m.test(text) || /^permissions:\s*write-all\s*$/m.test(text)) {
      findings.push({ rule: 'non-release-workflow-read-only', detail: `${path} asks for write access to repo contents` })
    }
    const head = text.split(/^jobs:/m)[0]
    if (workflowTriggers(text).includes('push') && /^\s*tags:/m.test(head)) {
      findings.push({ rule: 'only-release-runs-on-tags', detail: `${path} also runs on tag pushes` })
    }
  }
  return findings
}

/** The in-app updater reads GitHub Releases; check the publish config still points there. */
export function checkUpdaterConfig(pkg) {
  const findings = []
  const publish = pkg?.build?.publish
  const list = Array.isArray(publish) ? publish : publish ? [publish] : []
  if (list.length === 0) findings.push({ rule: 'publish-config', detail: 'package.json build.publish is missing' })
  for (const p of list) {
    if (p.provider !== 'github') findings.push({ rule: 'publish-provider', detail: `publish provider is ${p.provider}, expected github` })
    if (p.owner !== 'SukinShetty' || p.repo !== 'mybuildy') findings.push({ rule: 'publish-target', detail: `publish target is ${p.owner}/${p.repo}, expected SukinShetty/mybuildy` })
  }
  if (!pkg?.dependencies?.['electron-updater']) findings.push({ rule: 'updater-dependency', detail: 'electron-updater is not a production dependency' })
  return findings
}

/** Generated update feed files, checked only when a build produced them. */
export function checkUpdateFeedFiles(files) {
  const findings = []
  if (files.latestYml != null) {
    if (!/MyBuildy-Setup-.*\.exe/.test(files.latestYml)) findings.push({ rule: 'latest-yml', detail: 'dist/latest.yml does not name the Windows installer' })
  }
  if (files.appUpdateYml != null) {
    if (!/provider:\s*github/.test(files.appUpdateYml)) findings.push({ rule: 'app-update-yml', detail: 'app-update.yml provider is not github' })
    if (!/repo:\s*mybuildy/.test(files.appUpdateYml)) findings.push({ rule: 'app-update-yml', detail: 'app-update.yml repo is not mybuildy' })
  }
  return findings
}

/** Split gitleaks results into reviewed false positives and new hits. Never includes the matched text. */
export function classifySecretHits(hits, reviewed) {
  const known = new Set((reviewed ?? []).map((r) => r.fingerprint))
  const reviewedHits = []
  const newHits = []
  for (const h of hits) {
    const item = { fingerprint: h.Fingerprint, rule: h.RuleID, file: h.File, line: h.StartLine }
    if (known.has(h.Fingerprint)) reviewedHits.push(item)
    else newHits.push(item)
  }
  return { reviewedHits, newHits }
}

/** Overall status: any finding in any check means "findings". A check that could not run means "error". */
export function overallStatus(checks) {
  if (checks.some((c) => c.status === 'error')) return 'error'
  if (checks.some((c) => c.status === 'findings')) return 'findings'
  return 'clean'
}

export function exitCodeFor(status) {
  return status === 'clean' ? 0 : status === 'findings' ? 1 : 2
}
