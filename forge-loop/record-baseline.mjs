#!/usr/bin/env node
// Prints a new forge-loop/baseline.json for the current files. Does not write it:
//   node forge-loop/record-baseline.mjs > /tmp/baseline.json
// Changing the committed baseline is a reviewed decision, never an automatic step.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { sha256 } from './check-lib.mjs'

const root = resolve(new URL('.', import.meta.url).pathname, '..')
const paths = [
  ...readdirSync(join(root, '.github/workflows')).filter((f) => /\.ya?ml$/.test(f)).map((f) => `.github/workflows/${f}`),
  'electron.vite.config.ts', 'package.json', 'package-lock.json', 'scripts/check-licences.mjs',
].sort()
const files = Object.fromEntries(paths.map((p) => [p, existsSync(join(root, p)) ? sha256(readFileSync(join(root, p), 'utf8')) : null]))
const old = JSON.parse(readFileSync(join(root, 'forge-loop/baseline.json'), 'utf8'))
console.log(JSON.stringify({ ...old, recordedAt: new Date().toISOString().slice(0, 10), recordedFrom: process.argv[2] ?? 'unspecified', files }, null, 2))
