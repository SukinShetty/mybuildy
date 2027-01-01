// voice-loop-safety.test.ts — 0.1.1 stay-on mic: source rules.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (p: string): string => readFileSync(join(__dirname, p), 'utf8')

describe('stay-on mic safety rules', () => {
  it('the stay-on conversation never pastes, sends keys or presses Enter', () => {
    for (const f of ['conversation-listener.ts', 'spoken-task.ts', 'CompanionApp.tsx']) {
      const src = read(f)
      const stayOnPart = f === 'CompanionApp.tsx' ? src.slice(src.indexOf('// ─── Stay-on mic'), src.indexOf('const wakeRef')) : src
      expect(stayOnPart.length).toBeGreaterThan(100)
      expect(stayOnPart).not.toMatch(/sendPrompt|pastePrompt|sendToTerminal|keystroke|SendKeys|['"`](Enter|Return)['"`]/)
    }
  })

  it('the stay-on mic transcribes on this computer only (no online speech service)', () => {
    const src = read('CompanionApp.tsx')
    const part = src.slice(src.indexOf('new ConversationListener({'), src.indexOf('const keepMicOn'))
    expect(part).toMatch(/transcribeLocally/)
    expect(part).not.toMatch(/transcribeAudio/)
    expect(read('conversation-listener.ts')).not.toMatch(/fetch\(|elevenlabs/i)
  })

  it('interrupt stops the voice through the existing stop control', () => {
    const src = read('CompanionApp.tsx')
    expect(src).toMatch(/interruptBuildy: \(\) => window\.mybuildy\.voice\.stop\(\)/)
  })
})
