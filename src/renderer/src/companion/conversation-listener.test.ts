import { describe, it, expect } from 'vitest'
import { ConversationListener, shouldKeepMicOn, ECHO_TAIL_MS, type ConversationDeps } from './conversation-listener'
import type { MicHandle } from './wake-listener'

const RATE = 16000
const tone = (seconds: number, amp: number): Float32Array => {
  const a = new Float32Array(Math.round(RATE * seconds))
  for (let i = 0; i < a.length; i++) a[i] = amp * Math.sin(i / 3)
  return a
}
const silence = (seconds: number): Float32Array => new Float32Array(Math.round(RATE * seconds))

class FakeMic implements MicHandle {
  samples: ((s: Float32Array) => void) | null = null
  ended: (() => void) | null = null
  closed = false
  onSamples(h: (s: Float32Array) => void): void { this.samples = h }
  onEnded(h: () => void): void { this.ended = h }
  close(): void { this.closed = true }
  /** Feed audio in 4096-sample chunks, like the real microphone callback. */
  feed(audio: Float32Array): void {
    for (let i = 0; i < audio.length; i += 4096) this.samples?.(audio.slice(i, i + 4096))
  }
}

function setup(opts: { transcript?: string; fail?: boolean; speaking?: () => boolean } = {}) {
  const mic = new FakeMic()
  const heard: string[] = []
  const states: string[] = []
  let interrupts = 0
  let speaking = false
  let clock = 0
  const deps: ConversationDeps = {
    openMic: async () => mic,
    transcribe: async () => ({ success: !opts.fail, text: opts.transcript ?? 'what next?' }),
    onUtterance: async (text) => { heard.push(text) },
    isBuildySpeaking: () => (opts.speaking ? opts.speaking() : speaking),
    interruptBuildy: () => { interrupts++; speaking = false },
    onState: (s) => { states.push(s) },
    explainMicError: () => 'mic error',
    now: () => clock,
  }
  const listener = new ConversationListener(deps)
  return {
    mic, heard, states, listener,
    interrupts: () => interrupts,
    setSpeaking: (v: boolean) => { speaking = v },
    tick: (ms: number) => { clock += ms },
  }
}
const settle = () => new Promise((r) => setTimeout(r, 0))

describe('shouldKeepMicOn', () => {
  const base = { stayOn: true, watching: true, captureNoticeAccepted: true, robotVisible: true, listenModel: 'ready' as const, micButtonRecording: false }
  it('on only while the toggle is on and everything else allows it', () => {
    expect(shouldKeepMicOn(base)).toBe(true)
    expect(shouldKeepMicOn({ ...base, stayOn: false })).toBe(false)
    expect(shouldKeepMicOn({ ...base, watching: false })).toBe(false)
    expect(shouldKeepMicOn({ ...base, captureNoticeAccepted: false })).toBe(false)
    expect(shouldKeepMicOn({ ...base, robotVisible: false })).toBe(false)
    expect(shouldKeepMicOn({ ...base, listenModel: 'missing' })).toBe(false)
    expect(shouldKeepMicOn({ ...base, micButtonRecording: true })).toBe(false)
    expect(shouldKeepMicOn({ ...base, systemPaused: true })).toBe(false)
    expect(shouldKeepMicOn({ ...base, listenModel: 'off' })).toBe(true)
  })
})

describe('ConversationListener', () => {
  it('toggle on opens the mic; off closes it and nothing is heard afterwards', async () => {
    const s = setup()
    await s.listener.start()
    expect(s.listener.running).toBe(true)
    expect(s.listener.current).toBe('listening')
    s.listener.stop()
    expect(s.mic.closed).toBe(true)
    expect(s.listener.running).toBe(false)
    s.mic.feed(tone(1, 0.2)); s.mic.feed(silence(1.5))
    await settle()
    expect(s.heard).toEqual([])
  })

  it('a spoken turn ends after a pause and is handed on as text', async () => {
    const s = setup({ transcript: 'is it done?' })
    await s.listener.start()
    s.mic.feed(silence(1)); s.mic.feed(tone(1.2, 0.2)); s.mic.feed(silence(1.5))
    await settle()
    expect(s.heard).toEqual(['is it done?'])
    expect(s.listener.current).toBe('listening')
  })

  it('silence alone never produces a request (silence timeout)', async () => {
    const s = setup()
    await s.listener.start()
    s.mic.feed(silence(120))
    await settle()
    expect(s.heard).toEqual([])
    expect(s.interrupts()).toBe(0)
  })

  it('a click or cough is too short to count', async () => {
    const s = setup()
    await s.listener.start()
    s.mic.feed(silence(1)); s.mic.feed(tone(0.1, 0.5)); s.mic.feed(silence(1.5))
    await settle()
    expect(s.heard).toEqual([])
  })

  it('speaking while Buildy talks stops Buildy, and the new request is answered', async () => {
    const s = setup({ transcript: 'explain this error' })
    await s.listener.start()
    s.mic.feed(silence(1))
    s.setSpeaking(true)
    s.mic.feed(tone(1, 0.03)) // Buildy's own voice, as the mic hears it
    expect(s.interrupts()).toBe(0)
    s.mic.feed(tone(1.2, 0.25)) // the user talks over it
    expect(s.interrupts()).toBe(1)
    s.mic.feed(silence(1.5))
    await settle()
    expect(s.heard).toEqual(['explain this error'])
  })

  it("Buildy's own voice from the speakers never interrupts or becomes a request (no echo loop)", async () => {
    const s = setup({ transcript: 'what next?' })
    await s.listener.start()
    s.mic.feed(silence(1))
    for (let i = 0; i < 4; i++) {
      s.setSpeaking(true)
      s.mic.feed(tone(2.5, 0.04)) // Buildy talking, heard back at speaker level
      s.mic.feed(silence(0.3))
      s.setSpeaking(false)
      s.tick(1000)
      s.mic.feed(silence(1.2))
      await settle()
    }
    expect(s.interrupts()).toBe(0)
    expect(s.heard).toEqual([])
  })

  it('stop() during a turn: nothing is transcribed or answered', async () => {
    const s = setup()
    await s.listener.start()
    s.listener.stop()
    s.mic.feed(tone(1, 0.2)); s.mic.feed(silence(1.5))
    await settle()
    expect(s.heard).toEqual([])
  })

  it('a blocked microphone stops with a plain explanation', async () => {
    const states: string[] = []
    const l = new ConversationListener({
      openMic: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }) },
      transcribe: async () => ({ success: true, text: '' }),
      onUtterance: async () => {},
      isBuildySpeaking: () => false,
      interruptBuildy: () => {},
      onState: (st, m) => states.push(m ? st + ':' + m : st),
      explainMicError: () => 'blocked',
    })
    await l.start()
    expect(states.at(-1)).toBe('error:blocked')
    expect(l.running).toBe(false)
  })

  it('ECHO_TAIL_MS is short', () => { expect(ECHO_TAIL_MS).toBeLessThanOrEqual(500) })
})
