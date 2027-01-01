// The microphone is opened only when the user chooses: a click on the mic
// button, or while they have turned on the "Hey Buildy" wake word (off by
// default). Never during setup, and there is exactly one place that opens it.
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { defaultNonSecretSettings } from '../types'

const rendererDir = join(__dirname, '..')
const renderer = (...p: string[]): string => readFileSync(join(rendererDir, ...p), 'utf8')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) return sourceFiles(full)
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [full] : []
  })
}

describe('microphone permission', () => {
  it('setup never touches the microphone, and never turns the wake word on', () => {
    const wizard = renderer('setup', 'SetupWizard.tsx') + renderer('setup', 'setup-model.ts')
    expect(wizard).not.toMatch(/getUserMedia|mediaDevices|askForMediaAccess|openMicrophone|WakeListener|setWakeWord/)
    expect(wizard).not.toMatch(/wakeWordEnabled:\s*true/)
    const main = readFileSync(join(rendererDir, '..', '..', 'main', 'setup-permissions.ts'), 'utf8')
    expect(main).not.toMatch(/askForMediaAccess|getUserMedia/)
  })

  it('the wake word is off for a new user', () => {
    expect(defaultNonSecretSettings().wakeWordEnabled).toBe(false)
  })

  it('exactly one place in the app opens the microphone: openMicrophone in voice-mic.ts', () => {
    const callers = sourceFiles(rendererDir).filter((f) => /getUserMedia\(/.test(readFileSync(f, 'utf8')))
    expect(callers.map((f) => f.slice(rendererDir.length + 1).replace(/\\/g, '/'))).toEqual(['companion/voice-mic.ts'])
    const mic = renderer('companion', 'voice-mic.ts')
    expect([...mic.matchAll(/getUserMedia\(/g)]).toHaveLength(1)
    const start = mic.indexOf('export async function openMicrophone')
    expect(mic.indexOf('getUserMedia(')).toBeGreaterThan(start)
  })

  it('the robot opens it only from the mic button, the wake-word listener and the stay-on mic', () => {
    const src = renderer('companion', 'CompanionApp.tsx')
    const calls = [...src.matchAll(/openMicrophone\(\)/g)].map((m) => m.index!)
    expect(calls).toHaveLength(3)
    const rec = [src.indexOf('const startRecording'), src.indexOf('const discardRecording')]
    const wake = [src.indexOf('new WakeListener({'), src.indexOf('const runVoiceCommandRef')]
    const inside = (i: number, [a, b]: number[]): boolean => i > a && i < b
    expect(calls.filter((i) => inside(i, rec))).toHaveLength(1)
    expect(calls.filter((i) => inside(i, wake))).toHaveLength(1)
    const stayOn = [src.indexOf('new ConversationListener({'), src.indexOf('const keepMicOn')]
    expect(calls.filter((i) => inside(i, stayOn))).toHaveLength(1)
    // The stay-on mic starts only through its gate (shouldKeepMicOn), which needs the toggle on.
    expect(src).toMatch(/if \(keepMicOn\) void listener\.start\(\)/)
    // The listener is started only through the gate (shouldListenForWakeWord), never directly.
    expect([...src.matchAll(/listener\.start\(\)/g)].length).toBe(2) // wake word + stay-on mic, each behind its gate
    expect(src).not.toMatch(/wakeRef\.current\??\.start\(/)
    expect(src).toMatch(/if \(shouldListen\) void listener\.start\(\)/)
  })
})
