// stay-on-mic.spec.ts — the stay-on mic toggle on the robot (0.1.1).
// Checks the toggle is there, off by default, and turns on and off.
// The microphone itself is not opened here: on this machine nothing is watched,
// so the stay-on mic waits. Real microphone behaviour is not covered by e2e.

import { test, expect } from '@playwright/test'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { launchMyBuildy, type MyBuildyApp } from './helpers'

const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mybuildy-e2e-stayon-'))
let m: MyBuildyApp

test.beforeAll(async () => { m = await launchMyBuildy({ profileDir, keepProfile: true }) })
test.afterAll(async () => {
  await m?.close().catch(() => {})
  fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
})

test('stay-on mic toggle: off by default, turns on and off, and says audio stays on this computer', async () => {
  const toggle = m.companion.getByTestId('stay-on-toggle')
  await expect(toggle).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(toggle).toHaveText('Stay-on mic: off')
  await expect(toggle).toHaveAttribute('title', /stays on this computer/)

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await expect(toggle).toHaveText('Stay-on mic: on')
  // Nothing watched yet: the mic stays closed and the label says so.
  await expect(m.companion.getByText('Stay-on mic: waiting until I watch your coding agent')).toBeVisible()

  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await expect(toggle).toHaveText('Stay-on mic: off')
})

test('the robot bar still fits with the stay-on toggle', async () => {
  const r = await m.companion.evaluate(() => {
    const b = document.querySelector('.robot-bar')!.getBoundingClientRect()
    const t = document.querySelector('[data-testid="stay-on-toggle"]')!.getBoundingClientRect()
    return { left: b.left, right: b.right, tLeft: t.left, tRight: t.right, tBottom: t.bottom, win: window.innerWidth, h: window.innerHeight }
  })
  expect(r.left).toBeGreaterThanOrEqual(0)
  expect(r.right).toBeLessThanOrEqual(r.win)
  expect(r.tLeft).toBeGreaterThanOrEqual(0)
  expect(r.tRight).toBeLessThanOrEqual(r.win)
  expect(r.tBottom).toBeLessThanOrEqual(r.h)
})
