// conversation-listener.ts — the stay-on mic: a continuous conversation of
// listen → act → speak, hands-free. Runs ONLY while the user has turned the
// stay-on mic on (off by default) and MyBuildy is watching their coding agent.
//
// Microphone (opened only through voice-mic.ts openMicrophone) → the existing
// speech segmenter (speech-segmenter.ts): a stretch of speech ends after 0.7 s
// of quiet, or at 8 s. Each stretch is turned into text on this computer
// (transcribeLocally) and routed (spoken-task.ts). Audio never leaves the
// computer: this listener has no path to any online speech service.
//
// Interrupt: when a stretch of speech STARTS while Buildy is talking, Buildy's
// voice is stopped (the same stop the Stop button's voice uses).
//
// Not hearing itself: while Buildy talks, and for ECHO_TAIL_MS after, sound
// from the microphone only counts as the user if it is clearly louder than
// Buildy's own voice as the microphone hears it (the echo level, learned while
// Buildy talks). Browser echo cancellation is on as well (voice-mic.ts).
//
// Pure: everything outside is passed in (unit-tested with fakes and synthetic audio).

import { SpeechSegmenter } from './speech-segmenter'
import type { MicHandle } from './wake-listener'

export type ConversationState =
  | 'off'        // toggle off, or can't listen (not watching)
  | 'starting'   // opening the microphone
  | 'listening'  // mic open, waiting for the user
  | 'hearing'    // the user is speaking
  | 'working'    // turning speech into text / answering
  | 'error'      // stopped; the message says why

export interface ConversationDeps {
  openMic(): Promise<MicHandle>
  /** On-device speech-to-text only. */
  transcribe(samples: Float32Array): Promise<{ success: boolean; text: string; error?: string }>
  /** Act on what the user said (route it, answer by voice). */
  onUtterance(text: string): Promise<void>
  /** Is Buildy talking right now? */
  isBuildySpeaking(): boolean
  /** Stop Buildy's voice now (interrupt). */
  interruptBuildy(): void
  onState(state: ConversationState, message?: string): void
  explainMicError(error: unknown): string
  now?(): number
}

/** Stay-on listening runs only when ALL of these hold. */
export function shouldKeepMicOn(input: {
  stayOn: boolean
  watching: boolean
  captureNoticeAccepted: boolean
  robotVisible: boolean
  listenModel: 'missing' | 'off' | 'loading' | 'ready' | 'failed'
  micButtonRecording: boolean
  systemPaused?: boolean
}): boolean {
  return input.stayOn === true && input.watching && input.captureNoticeAccepted && input.robotVisible &&
    input.listenModel !== 'missing' && input.listenModel !== 'failed' && !input.micButtonRecording &&
    input.systemPaused !== true
}

export const STAY_ON_NEEDS_LOCAL_MESSAGE =
  "The stay-on mic needs MyBuildy's on-device listening model, which is missing on this computer. Reinstall MyBuildy to use it."

const FRAME = 480 // 30 ms at 16 kHz
/** After Buildy stops talking, its sound can still reach the mic for a moment. */
export const ECHO_TAIL_MS = 400
/** While Buildy talks, sound must be this many times louder than its echo to count as the user. */
export const BARGE_IN_RATIO = 2.5
/** ...and at least this loud, whatever the echo. */
const BARGE_IN_MIN_LEVEL = 0.01
const MAX_RESTARTS = 3

function rms(f: Float32Array): number {
  let sum = 0
  for (let i = 0; i < f.length; i++) sum += f[i] * f[i]
  return Math.sqrt(sum / f.length)
}

export class ConversationListener {
  private readonly deps: ConversationDeps
  private mic: MicHandle | null = null
  private segmenter: SpeechSegmenter | null = null
  private wanted = false
  private session = 0
  private state: ConversationState = 'off'
  private busy = false
  private queued: Float32Array | null = null
  private restarts = 0

  // Echo tracking
  private pending = new Float32Array(0)
  private echoLevel = 0
  private lastSpeakingAt = -Infinity
  private lastLevel = 0
  private stretchIsEcho = false
  private stretchInterrupted = false
  private inStretch = false

  constructor(deps: ConversationDeps) {
    this.deps = deps
  }

  get running(): boolean {
    return this.mic !== null
  }

  get current(): ConversationState {
    return this.state
  }

  private now(): number {
    return (this.deps.now ?? Date.now)()
  }

  private setState(state: ConversationState, message?: string): void {
    this.state = state
    this.deps.onState(state, message)
  }

  async start(): Promise<void> {
    if (this.wanted) return
    this.wanted = true
    this.restarts = 0
    await this.open()
  }

  stop(): void {
    this.wanted = false
    this.session++
    this.closeMic()
    this.queued = null
    this.busy = false
    this.setState('off')
  }

  private async open(): Promise<void> {
    const session = ++this.session
    this.setState('starting')
    let mic: MicHandle
    try {
      mic = await this.deps.openMic()
    } catch (error) {
      if (session !== this.session) return
      this.wanted = false
      this.setState('error', this.deps.explainMicError(error))
      return
    }
    if (session !== this.session || !this.wanted) { mic.close(); return }
    this.mic = mic
    this.pending = new Float32Array(0)
    this.echoLevel = 0
    this.inStretch = false
    this.segmenter = new SpeechSegmenter(
      (segment) => { void this.onSegment(segment, session) },
      () => this.onSpeechStart(),
    )
    mic.onSamples((samples) => {
      if (session !== this.session) return
      this.trackEcho(samples)
      this.segmenter?.push(samples)
    })
    mic.onEnded(() => { if (session === this.session) void this.micLost() })
    this.setState('listening')
  }

  private closeMic(): void {
    this.mic?.close()
    this.mic = null
    this.segmenter = null
  }

  private async micLost(): Promise<void> {
    this.closeMic()
    this.session++
    if (!this.wanted) { this.setState('off'); return }
    if (this.restarts >= MAX_RESTARTS) {
      this.wanted = false
      this.setState('error', "MyBuildy lost the microphone. Check it's plugged in, then turn the stay-on mic on again.")
      return
    }
    this.restarts++
    await this.open()
  }

  /** Follow Buildy's echo level frame by frame, and spot the user talking over it. */
  private trackEcho(samples: Float32Array): void {
    let buf = samples
    if (this.pending.length) {
      buf = new Float32Array(this.pending.length + samples.length)
      buf.set(this.pending)
      buf.set(samples, this.pending.length)
    }
    let i = 0
    for (; i + FRAME <= buf.length; i += FRAME) this.echoFrame(rms(buf.subarray(i, i + FRAME)))
    this.pending = buf.slice(i)
  }

  private echoFrame(level: number): void {
    const t = this.now()
    const speaking = this.deps.isBuildySpeaking()
    if (speaking) this.lastSpeakingAt = t
    const guarded = speaking || t - this.lastSpeakingAt < ECHO_TAIL_MS
    if (!guarded) {
      this.echoLevel = 0
      return
    }
    this.lastLevel = level
    if (this.inStretch && this.stretchIsEcho && this.louderThanEcho(level)) {
      // The user started talking over Buildy.
      this.stretchIsEcho = false
      this.setState('hearing')
      this.interrupt()
    }
    if (!this.inStretch) {
      // Learn the echo between stretches: rises quickly to Buildy's level, falls slowly.
      this.echoLevel = level > this.echoLevel ? this.echoLevel * 0.5 + level * 0.5 : this.echoLevel * 0.98 + level * 0.02
    }
  }

  private louderThanEcho(level: number): boolean {
    return level > Math.max(BARGE_IN_MIN_LEVEL, this.echoLevel * BARGE_IN_RATIO)
  }

  private guardedNow(): boolean {
    return this.deps.isBuildySpeaking() || this.now() - this.lastSpeakingAt < ECHO_TAIL_MS
  }

  private onSpeechStart(): void {
    this.inStretch = true
    this.stretchInterrupted = false
    if (!this.guardedNow()) {
      this.stretchIsEcho = false
      this.setState('hearing')
      return
    }
    // Buildy is talking: is this Buildy's own voice coming back, or the user?
    if (this.deps.isBuildySpeaking() && this.louderThanEcho(this.lastLevel)) {
      this.stretchIsEcho = false
      this.setState('hearing')
      this.interrupt()
      return
    }
    this.stretchIsEcho = true
  }

  private interrupt(): void {
    if (this.stretchInterrupted) return
    this.stretchInterrupted = true
    this.deps.interruptBuildy()
  }

  private async onSegment(segment: Float32Array, session: number): Promise<void> {
    const wasEcho = this.stretchIsEcho
    this.inStretch = false
    this.stretchIsEcho = false
    if (session !== this.session || !this.wanted) return
    if (wasEcho) {
      // Only Buildy's own voice: never transcribed, never answered.
      if (this.state === 'hearing') this.setState('listening')
      return
    }
    if (this.busy) {
      this.queued = segment // keep only the latest while the last one is handled
      return
    }
    await this.handle(segment, session)
  }

  private async handle(segment: Float32Array, session: number): Promise<void> {
    this.busy = true
    this.setState('working')
    try {
      let result: { success: boolean; text: string; error?: string }
      try {
        result = await this.deps.transcribe(segment)
      } catch {
        result = { success: false, text: '' }
      }
      if (session !== this.session || !this.wanted) return
      const text = (result.text || '').trim()
      if (result.success && text) {
        try {
          await this.deps.onUtterance(text)
        } catch (error) {
          console.warn('[StayOn] request failed:', String(error).slice(0, 120))
        }
      }
    } finally {
      this.busy = false
      if (session === this.session && this.wanted) {
        const next = this.queued
        this.queued = null
        if (next) void this.handle(next, session)
        else if (this.state === 'working') this.setState('listening')
      }
    }
  }
}
