// CompanionApp.tsx
// Live companion UI — orb + controls + speech bubble + push-to-talk.
// Flow: click orb → show MyBuildy your coding agent → live watching → speak/bubble on changes → ask questions.

import React, { useEffect, useRef, useState, useCallback } from 'react'
import { StopGeneration, transcribeAndAsk } from './voice-question'
import { WakeListener, shouldListenForWakeWord, type ListenIndicator } from './wake-listener'
import { openMicrophone, micButtonState, micErrorMessage, type ListenModel, type OpenedMic } from './voice-mic'
import type { VoiceCommand } from './wake-phrase'
import { ConversationListener, shouldKeepMicOn, STAY_ON_NEEDS_LOCAL_MESSAGE, type ConversationState } from './conversation-listener'
import { routeSpokenTask, questionForTask, goalSavedReply, ASK_FOR_GOAL_REPLY } from './spoken-task'
import { useCompanionStore } from '../store/useCompanionStore'
import { Mascot } from '../components/Mascot'
import { deriveMascotSignals, type MascotAlignment } from './mascot-signals'
import { currentAnimation, reactionSeconds, robotGlow, type RobotReaction, type RobotSituation } from './robot-animation'
import { nextStepLabel } from './next-step'
import { ResolvedHandoffs } from '../handoff'
import { robotSizeText } from '../robot-size'
import { robotHiddenMessage, hideButtonTitle } from '../robot-hidden'
import { useRefreshWhileOpen } from '../components/useRefreshWhileOpen'
import { BAR_BACKGROUND_CSS, ICON_COLOR, ICON_HOVER_COLOR, ICON_HOVER_BACKGROUND_CSS } from './robot-theme'
import type { AnalysisResult, WatchStatus, VoiceFallback, UpdateNotice } from '../types'
import { updateNoticeView } from './update-notice'
import { isModelConfigured, CAPTURE_NOTICE_MESSAGE, WAKE_WORD_AVAILABLE, WAKE_WORD_COMING_SOON_HINT } from '../types'
import type { CompanionState, MicState } from '../store/useCompanionStore'

interface WindowItem { id: string; name: string; thumbnailBase64: string }

/** Silence after a spoken sentence before Buildy counts as done talking. */
const BUILDY_GAP_MS = 1500

export function CompanionApp(): React.ReactElement {
  const {
    avatarState, latestAnalysis, isMuted, isPaused, isQuietMode,
    watchedWindowName, watchedSourceMessage, analyzing, pastedPromptId, showWindowPicker,
    micState, micError, lastAnswer,
    setAvatarState, setLatestAnalysis, setMuted, setQuietMode,
    setWatchStatus, setPastedPromptId, setShowWindowPicker,
    setMicState, setMicError, setLastAnswer,
    clearAnalysis,
  } = useCompanionStore()

  const [windowList, setWindowList] = useState<WindowItem[]>([])
  const [needsSetup, setNeedsSetup] = useState(false)
  const [hasElevenKey, setHasElevenKey] = useState(false)
  const [sentFlash, setSentFlash] = useState(false)
  // One-time privacy disclosure (first window pick). The accepted flag is
  // persisted in main; while it's false the chosen window is parked in
  // pendingPick until the user hits Continue (Cancel aborts the pick).
  const [captureNoticeAccepted, setCaptureNoticeAccepted] = useState(true)
  const [pendingPick, setPendingPick] = useState<{ id: string; name: string } | null>(null)
  const [confirmQuit, setConfirmQuit] = useState(false)
  const [sizeToast, setSizeToast] = useState<string | null>(null)
  const [hiding, setHiding] = useState(false)
  // ElevenLabs failed, so the computer's voice is speaking — said plainly, with why.
  const [voiceFallback, setVoiceFallback] = useState<VoiceFallback | null>(null)
  const [voiceNoticeDismissed, setVoiceNoticeDismissed] = useState<string | null>(null)
  const [updateNotice, setUpdateNotice] = useState<UpdateNotice | null>(null)
  // A line waits while Buildy's voice is still loading: he's getting ready to speak.
  const [voicePreparing, setVoicePreparing] = useState(false)
  const mascotWrapRef = useRef<HTMLDivElement | null>(null)
  const isMutedRef = useRef(isMuted)
  isMutedRef.current = isMuted
  const mediaRecorderRef = useRef<MediaRecorder | null>(null)
  const audioChunksRef = useRef<Blob[]>([])
  const recorderStopRef = useRef<(() => void) | null>(null)
  const stopGenRef = useRef(new StopGeneration())
  const micRef = useRef<OpenedMic | null>(null)
  const samplesRef = useRef<Float32Array[]>([])
  // On-device listening (mic button + wake word) and the "Hey Buildy" wake word (off by default).
  const [listenModel, setListenModel] = useState<ListenModel>('off')
  const [wakeWordEnabled, setWakeWordEnabled] = useState(false)
  const [systemPaused, setSystemPaused] = useState(false) // asleep / screen locked
  const [listenIndicator, setListenIndicator] = useState<ListenIndicator>('off')
  const [listenMessage, setListenMessage] = useState<string | null>(null)
  const [robotVisible, setRobotVisible] = useState(document.visibilityState !== 'hidden')
  // Stay-on mic (0.1.1): a continuous conversation, off by default, never remembered across launches.
  const [stayOn, setStayOn] = useState(false)
  const [stayOnState, setStayOnState] = useState<ConversationState>('off')
  const [stayOnMessage, setStayOnMessage] = useState<string | null>(null)

  // ─── Robot animation signals ────────────────────────────────────────
  // Alignment glow, one-off reactions, "!" badge and the drag direction.
  // Derived from existing IPC events via deriveMascotSignals and
  // robot-animation.ts (both pure, unit-tested).
  const [alignment, setAlignment] = useState<MascotAlignment | null>(null)
  const [reaction, setReaction] = useState<{ type: RobotReaction; startedAt: number } | null>(null)
  const [showAlertBadge, setShowAlertBadge] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [dragDirection, setDragDirection] = useState<'left' | 'right' | null>(null)
  // Previously seen analysis — reactions fire on transitions, not repeats.
  const prevAnalysisRef = useRef<AnalysisResult | null>(null)
  // Hand-offs the user answered or dismissed in the guidance window: their "!"
  // badge clears at once and never comes back for them (handoff.ts).
  const resolvedHandoffsRef = useRef(new ResolvedHandoffs())

  // A one-off reaction plays from now; afterwards the ongoing state returns.
  const fireReaction = useCallback((type: RobotReaction) => {
    setReaction({ type, startedAt: Date.now() })
  }, [])
  useEffect(() => {
    if (!reaction) return
    const timer = setTimeout(() => setReaction(null), reactionSeconds(reaction.type) * 1000 + 50)
    return () => clearTimeout(timer)
  }, [reaction])

  // New watching session (or none): forget analysis-derived mascot signals.
  const resetMascotSignals = useCallback(() => {
    prevAnalysisRef.current = null
    resolvedHandoffsRef.current.clear()
    setAlignment(null)
    setShowAlertBadge(false)
  }, [])

  // ─── Check if a provider key + model are configured ─────────────────
  // Re-checked periodically so saving Settings updates the mascot label and
  // the mic button without restarting the companion.

  useEffect(() => {
    let alive = true
    const check = (): void => {
      window.mybuildy.loadSettings().then((s) => {
        if (!alive) return
        setNeedsSetup(!isModelConfigured(s))
        setHasElevenKey(!!s.hasElevenLabsKey)
        setCaptureNoticeAccepted(s.captureNoticeAccepted)
        setWakeWordEnabled(s.wakeWordEnabled === true)
      }).catch(() => {})
      window.mybuildy.listenStatus().then((m) => { if (alive) setListenModel(m) }).catch(() => {})
    }
    check()
    const timer = setInterval(check, 5000)
    return () => { alive = false; clearInterval(timer) }
  }, [])

  // ─── IPC listeners (once) ───────────────────────────────────────────

  useEffect(() => {
    // The one watch (main owns it; the Guidance tab shows the same). Nothing
    // watched any more: the old analysis, glow, badge and panel go with it.
    const applyWatchStatus = (s: WatchStatus): void => {
      setWatchStatus(s)
      if (!s.windowName) { clearAnalysis(); resetMascotSignals(); window.mybuildy.hideGuidance() }
    }
    // The status on opening: just take it. Nothing has been shown yet to clear, and
    // a late reply must never wipe an analysis or badge that arrived meanwhile.
    void window.mybuildy.getWatchStatus().then(({ status }) => setWatchStatus(status))
    void window.mybuildy.getVoiceFallback().then(setVoiceFallback)
    void window.mybuildy.update.get().then(setUpdateNotice).catch(() => {})
    const unsubs = [
      window.mybuildy.update.onNotice(setUpdateNotice),
      window.mybuildy.onVoiceFallback(setVoiceFallback),
      window.mybuildy.onVoicePreparing(setVoicePreparing),
      window.mybuildy.onWatchStatus(applyWatchStatus),
      // Stop, from here or the Guidance tab: drop a recording in progress (main
      // has already ended the watch and silenced the voice).
      window.mybuildy.onStopped(() => {
        discardRecording()
        setMicState('idle'); setAvatarState('idle')
        setShowAlertBadge(false)
      }),
      window.mybuildy.onCompanionAnalysis((_: unknown, a: AnalysisResult) => {
        setLastAnswer(null)
        setLatestAnalysis(a)
        // Mascot signals: alignment glow + transition reactions + "!" badge.
        // The badge is only CLEARED when the user opens the panel themselves
        // (orb click / show-last) — the auto-show below doesn't count as seen.
        const resolved = resolvedHandoffsRef.current
        const signals = deriveMascotSignals(a, prevAnalysisRef.current, (x) => resolved.isResolved(x))
        prevAnalysisRef.current = a
        setAlignment(signals.alignment)
        if (signals.reaction) fireReaction(signals.reaction)
        if (signals.raiseAlertBadge) setShowAlertBadge(true)
        // Render guidance in its OWN window so it never overflows the mascot.
        window.mybuildy.showGuidance(a)
      }),
      // "I'll decide" / "Skip for now" on the hand-off card: the alert is handled.
      window.mybuildy.onHandoffResolved((ref) => {
        resolvedHandoffsRef.current.resolve(ref)
        setShowAlertBadge(false)
      }),
      window.mybuildy.onCompanionState((_: unknown, s: string) => setAvatarState(s as CompanionState)),
      // NOTE: audio is no longer played here. Playback lives in the main-process
      // voice player (hidden window) so it survives this window being backgrounded.
      window.mybuildy.onCompanionAnswer((_: unknown, d: { question: string; answer: string }) => {
        setLastAnswer(d)
        setMicState('idle')
        // Show the spoken-question answer in the guidance window.
        window.mybuildy.showGuidanceAnswer(d)
      }),
      window.mybuildy.onCompanionShutdown(() => window.mybuildy.voice.stop()),
      // Project switched: nothing from the old project stays on the mascot.
      window.mybuildy.onProjectSwitched(() => { clearAnalysis(); setLastAnswer(null); resetMascotSignals() }),
      // Brief "Sent" status after a successful Send to Claude Code.
      window.mybuildy.onSendStatus((_: unknown, status: string) => {
        if (status === 'sent') {
          // That prompt is done: the line never offers to paste it again.
          setPastedPromptId(useCompanionStore.getState().latestAnalysis?.promptId ?? null)
          setSentFlash(true)
          setTimeout(() => setSentFlash(false), 2000)
        }
      }),
      // Window drag (from main's 'move' events) — the robot runs that way.
      window.mybuildy.onCompanionDrag((_: unknown, d: boolean, direction: 'left' | 'right' | null) => {
        setDragging(d)
        setDragDirection(direction)
      }),
    ]
    return () => { unsubs.forEach((u) => u()) }
  }, [])

  // ─── Window picker ──────────────────────────────────────────────────

  // A fresh list every time it opens, and again while it stays open.
  useRefreshWhileOpen(showWindowPicker, async () => {
    const wins = await window.mybuildy.listWindows()
    setWindowList(wins.map((w) => ({ id: w.id, name: w.name, thumbnailBase64: w.thumbnailBase64 })))
  })

  async function openPicker(): Promise<void> {
    const s = await window.mybuildy.loadSettings()
    setHasElevenKey(!!s.hasElevenLabsKey)
    // Refresh the disclosure flag from the FRESH settings too: the state
    // starts true (fail-open), so a failed mount-time load must not let a
    // pick silently skip the one-time privacy notice.
    setCaptureNoticeAccepted(s.captureNoticeAccepted)
    if (!isModelConfigured(s)) { setNeedsSetup(true); return }
    setNeedsSetup(false)
    const wins = await window.mybuildy.listWindows()
    setWindowList(wins.map((w) => ({ id: w.id, name: w.name, thumbnailBase64: w.thumbnailBase64 })))
    setShowWindowPicker(true)
  }

  async function pickWindow(id: string, name: string): Promise<void> {
    setShowWindowPicker(false)
    // First-ever pick: show the one-time privacy disclosure before anything
    // is captured. Continue proceeds with this pick; Cancel aborts it.
    if (!captureNoticeAccepted) {
      setPendingPick({ id, name })
      return
    }
    await startWatchingWindow(id, name)
  }

  async function startWatchingWindow(id: string, name: string): Promise<void> {
    clearAnalysis()
    resetMascotSignals()  // fresh session: no stale glow/badge from the old window
    window.mybuildy.hideGuidance()  // drop any stale guidance from the previous window
    window.mybuildy.voice.resetDedup()  // fresh watching session can speak anything
    await window.mybuildy.selectWatchSource(id, name)
  }

  async function onCaptureNoticeContinue(): Promise<void> {
    const pick = pendingPick
    setPendingPick(null)
    try {
      await window.mybuildy.acceptCaptureNotice()
      setCaptureNoticeAccepted(true)
    } catch (e) {
      console.warn('[Companion] could not persist capture-notice acceptance:', e)
      // Proceed anyway for this session — the notice will simply show again.
    }
    if (pick) await startWatchingWindow(pick.id, pick.name)
  }

  function onCaptureNoticeCancel(): void {
    setPendingPick(null) // abort the window pick entirely
  }

  // ─── Click-to-talk ───────────────────────────────────────────────────
  // On this computer when the listening model is here (the usual case), else
  // ElevenLabs if a key is saved, else the button explains (voice-mic.ts).

  const micButton = micButtonState({ listenModel, hasElevenKey, watching: !!watchedWindowName })

  const startRecording = useCallback(async () => {
    if (!watchedWindowName) return
    setMicError(null)
    const button = micButtonState({ listenModel, hasElevenKey, watching: true })
    if (!button.canRecord) { setMicError(button.explain); return }
    const onDevice = button.via === 'on-device'

    let mic: OpenedMic
    try {
      // NOTE: deliberately does NOT stop audio (Invariant 2). Starting the mic
      // while MyBuildy is talking lets it finish; recording proceeds in parallel.
      mic = await openMicrophone()
    } catch (err) {
      console.error('[Mic] could not open the microphone:', (err as { name?: string })?.name)
      setMicState('idle')
      setMicError(micErrorMessage(err, window.mybuildy.platform))
      return
    }
    micRef.current = mic
    // One Stop generation for the whole question: recording → transcription → question.
    const startedAt = stopGenRef.current.current()
    const ask = (question: string): Promise<void> => window.mybuildy.askQuestion(question) // never log the text
    const finish = async (audio: ArrayBuffer | Float32Array, tooShort: boolean): Promise<void> => {
      if (stopGenRef.current.current() !== startedAt) {
        console.log('[Mic] Recording discarded (Stop) — not transcribed')
        setMicState('idle')
        return
      }
      if (tooShort) {
        setMicState('idle')
        setMicError('Too short — click mic, speak, click again.')
        return
      }
      try {
        const outcome = await transcribeAndAsk(audio as ArrayBuffer, startedAt, stopGenRef.current, {
          transcribe: () => onDevice
            ? window.mybuildy.transcribeLocally(audio as Float32Array)
            : window.mybuildy.transcribeAudio(audio as ArrayBuffer),
          ask,
          onStatus: (status, error) => { setMicState(status); setMicError(error ?? null) },
        })
        if (outcome === 'cancelled') setMicState('idle')
        else if (outcome === 'asked') setMicState('idle')
      } catch (err) {
        console.error('[Mic] Error:', err)
        setMicState('idle')
        setMicError(`Error: ${String(err).slice(0, 80)}`)
      }
    }

    if (onDevice) {
      samplesRef.current = []
      mic.onSamples((chunk) => samplesRef.current.push(chunk))
      recorderStopRef.current = () => {
        mic.close()
        const total = samplesRef.current.reduce((n, c) => n + c.length, 0)
        const all = new Float32Array(total)
        let at = 0
        for (const c of samplesRef.current) { all.set(c, at); at += c.length }
        samplesRef.current = []
        void finish(all, total < 16_000 * 0.4)
      }
    } else {
      const recorder = new MediaRecorder(mic.stream, { mimeType: 'audio/webm;codecs=opus' })
      audioChunksRef.current = []
      recorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunksRef.current.push(e.data) }
      recorder.onstop = async () => {
        mic.close()
        const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' })
        audioChunksRef.current = []
        void finish(await blob.arrayBuffer(), blob.size < 500)
      }
      mediaRecorderRef.current = recorder
      recorder.start()
      recorderStopRef.current = () => { if (recorder.state === 'recording') recorder.stop() }
    }
    setMicState('listening')
    console.log(`[Mic] Recording started (${onDevice ? 'on this computer' : 'ElevenLabs'}) — click mic again to stop`)
  }, [watchedWindowName, listenModel, hasElevenKey])

  // Stop: bump the generation (cancels a transcription or question already
  // under way) and end any recording — it is discarded, never transcribed.
  const discardRecording = useCallback(() => {
    stopGenRef.current.bump()
    stopRecording()
  }, [])

  const stopRecording = useCallback(() => {
    const stop = recorderStopRef.current
    recorderStopRef.current = null
    mediaRecorderRef.current = null
    micRef.current = null
    if (stop) {
      stop()
      console.log('[Mic] Recording stopped — processing...')
    }
  }, [])

  // ─── "Hey Buildy" wake word ──────────────────────────────────────────
  // At launch WAKE_WORD_AVAILABLE is false, so shouldListenForWakeWord stays
  // false even if an earlier test build saved the setting on. Listening runs
  // only while ALL are true: the flag is on, the user turned it on (Settings >
  // Voice), MyBuildy is watching, the one-time notice was accepted, the robot is
  // on screen, the listening model is here, and the mic button isn't recording.

  const runVoiceCommand = useCallback(async (command: VoiceCommand) => {
    if (command.kind === 'suggest-prompt') {
      // "give me the prompt": MyBuildy looks now and shows the next prompt (never presses Enter).
      await window.mybuildy.analyzeNow()
    } else if (command.kind === 'ask') {
      setMicState('answering')
      try { await window.mybuildy.askQuestion(command.question) } finally { setMicState('idle') }
    }
  }, [])

  // ─── Stay-on mic ─────────────────────────────────────────────────────
  // Listen → act → speak, hands-free, while the toggle is on. On-device
  // listening only (audio stays on this computer). Speaking while Buildy talks
  // stops Buildy's voice (interrupt). Never pastes and never presses Enter.
  const handleSpokenTurn = useCallback(async (text: string) => {
    const task = routeSpokenTask(text)
    if (task.kind === 'none') return
    if (task.kind === 'set-goal') {
      if (!task.goalText) {
        window.mybuildy.showGuidanceAnswer({ question: text, answer: ASK_FOR_GOAL_REPLY })
        await window.mybuildy.askQuestion(ASK_FOR_GOAL_REPLY + ' Answer with exactly that question.')
        return
      }
      // Same save as the Goal screen (GOAL_SET), keeping the goal's other answers.
      const existing = await window.mybuildy.goal.get()
      await window.mybuildy.goal.set({ ...(existing ?? {}), purpose: task.goalText })
      const answer = goalSavedReply(task.goalText)
      setLastAnswer({ question: text, answer })
      window.mybuildy.showGuidanceAnswer({ question: text, answer })
      // Spoken confirmation through the normal answer flow.
      await window.mybuildy.askQuestion(`Say exactly this and nothing else: ${answer}`)
      return
    }
    const question = questionForTask(task)
    if (question) await window.mybuildy.askQuestion(question)
  }, [])
  const handleSpokenTurnRef = useRef(handleSpokenTurn)
  handleSpokenTurnRef.current = handleSpokenTurn
  // Buildy is talking while a sentence is playing (speech progress; null = stopped).
  const buildyTalkingRef = useRef(false)
  const stayOnStateRef = useRef<ConversationState>('off')
  const conversationRef = useRef<ConversationListener | null>(null)
  if (!conversationRef.current) {
    conversationRef.current = new ConversationListener({
      openMic: () => openMicrophone(),
      transcribe: (samples) => window.mybuildy.transcribeLocally(samples),
      onUtterance: (text) => handleSpokenTurnRef.current(text),
      isBuildySpeaking: () => buildyTalkingRef.current,
      interruptBuildy: () => window.mybuildy.voice.stop(),
      onState: (state, message) => { stayOnStateRef.current = state; setStayOnState(state); setStayOnMessage(message ?? null) },
      explainMicError: (error) => micErrorMessage(error, window.mybuildy.platform),
    })
  }
  const keepMicOn = shouldKeepMicOn({
    stayOn, watching: !!watchedWindowName, captureNoticeAccepted, robotVisible, listenModel,
    micButtonRecording: micState === 'listening' && !stayOn, systemPaused,
  })
  useEffect(() => {
    const listener = conversationRef.current
    if (!listener) return
    if (keepMicOn) void listener.start()
    else listener.stop()
  }, [keepMicOn])
  useEffect(() => () => conversationRef.current?.stop(), [])
  useEffect(() => {
    // Between two sentences there is a short gap (the next one may still be
    // made), so "stopped talking" is only believed after BUILDY_GAP_MS of silence.
    let gapTimer: ReturnType<typeof setTimeout> | null = null
    const off = window.mybuildy.onSpeechProgress((_e: unknown, chunkText: string | null) => {
      if (gapTimer) { clearTimeout(gapTimer); gapTimer = null }
      if (chunkText !== null) buildyTalkingRef.current = true
      // The user is talking right now: a line that starts (an older answer
      // arriving late) must not talk over them.
      if (chunkText !== null && stayOnStateRef.current === 'hearing') window.mybuildy.voice.stop()
      else gapTimer = setTimeout(() => { buildyTalkingRef.current = false; gapTimer = null }, BUILDY_GAP_MS)
    })
    return () => { off(); if (gapTimer) clearTimeout(gapTimer) }
  }, [])

  const wakeRef = useRef<WakeListener | null>(null)
  if (!wakeRef.current) {
    wakeRef.current = new WakeListener({
      openMic: () => openMicrophone(),
      spot: (samples, reset) => window.mybuildy.spotWakeWord(samples, reset),
      transcribe: (samples) => window.mybuildy.transcribeLocally(samples),
      onCommand: (command) => runVoiceCommandRef.current(command),
      onIndicator: (state, message) => { setListenIndicator(state); setListenMessage(message ?? null) },
      explainMicError: (error) => micErrorMessage(error, window.mybuildy.platform),
    })
  }
  const runVoiceCommandRef = useRef(runVoiceCommand)
  runVoiceCommandRef.current = runVoiceCommand

  const shouldListen = shouldListenForWakeWord({
    wakeWordEnabled, watching: !!watchedWindowName, captureNoticeAccepted, robotVisible, listenModel,
    micButtonRecording: micState === 'listening', systemPaused,
  })
  useEffect(() => {
    const listener = wakeRef.current
    if (!listener) return
    if (shouldListen) void listener.start()
    else listener.stop()
  }, [shouldListen])
  useEffect(() => () => wakeRef.current?.stop(), [])
  useEffect(() => window.mybuildy.onListenPaused((paused) => setSystemPaused(paused)), [])
  useEffect(() => window.mybuildy.onWakeWordChanged((on) => { setWakeWordEnabled(on); if (on) setListenMessage(null) }), [])
  useEffect(() => {
    const onVisibility = (): void => setRobotVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', onVisibility)
    const onDevices = (): void => { void wakeRef.current?.microphoneChanged() }
    navigator.mediaDevices?.addEventListener?.('devicechange', onDevices)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      navigator.mediaDevices?.removeEventListener?.('devicechange', onDevices)
    }
  }, [])

  // ─── Handlers ───────────────────────────────────────────────────────

  function onOrbClick(): void {
    if (needsSetup) { window.mybuildy.openPanel(); return }
    if (!watchedWindowName) { openPicker(); return }
    // The user is opening the guidance panel — the "!" alert is now seen.
    setShowAlertBadge(false)
    // Re-show the latest guidance/answer in the guidance window.
    if (latestAnalysis) window.mybuildy.showGuidance(latestAnalysis)
    else if (lastAnswer) window.mybuildy.showGuidanceAnswer(lastAnswer)
    else openPicker()
  }
  // Stop means stop: main ends the watch (cancelling any analysis in flight) and
  // silences the voice, then tells this window and the Guidance tab (onStopped
  // above discards an active recording without transcribing it).
  function onStop(): void {
    discardRecording()
    void window.mybuildy.stopCompanion()
  }
  function onMute(): void { const m = !isMuted; setMuted(m); window.mybuildy.voice.setMuted(m) }
  // Pause / Resume = Auto off / on in the Guidance tab. Main pauses (and
  // silences the voice) and sends the new status to both windows.
  function onPause(): void {
    if (isPaused) void window.mybuildy.resumeCompanion()
    else void window.mybuildy.pauseCompanion()
  }
  function onQuiet(): void { const q = !isQuietMode; setQuietMode(q); window.mybuildy.setQuietMode(q) }
  function onSettings(): void { window.mybuildy.openPanel() }
  // Hide: the robot and its guidance panel go away; watching carries on.
  // First say how to bring him back (taskbar / Dock), then go.
  function onHide(): void {
    if (hiding) return
    setHiding(true)
    setTimeout(() => {
      setHiding(false)
      window.mybuildy.robot.hide()
    }, HIDE_NOTICE_MS)
  }

  // Robot size: show it briefly whenever it changes (Settings or zooming).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = window.mybuildy.robot.onScaleChanged((scale) => {
      setSizeToast(robotSizeText(scale))
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => setSizeToast(null), 1500)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [])

  // Ctrl/Cmd + scroll wheel over the robot zooms it (one step per notch).
  useEffect(() => {
    const el = mascotWrapRef.current
    if (!el) return
    let last = 0
    const onWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault() // never the page's own zoom
      const now = Date.now()
      if (now - last < 120 || e.deltaY === 0) return
      last = now
      void window.mybuildy.robot.zoom(e.deltaY < 0 ? 'in' : 'out')
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])
  // Re-summon the most recent guidance even when no new analysis has arrived.
  // User-opened panel — clear the "!" alert badge.
  function onShowLast(): void { setShowAlertBadge(false); window.mybuildy.showLastGuidance() }

  function onMicToggle(): void {
    if (stayOn) { setStayOn(false); return } // stay-on mic is on: the mic button turns it off
    if (micState === 'listening') { stopRecording(); return }
    if (!micButton.canRecord) { setMicError(micButton.explain); return }
    if (micState !== 'idle') return // don't interrupt transcribing/answering
    startRecording()
  }

  // ─── Render ─────────────────────────────────────────────────────────

  // Always the next action, in plain words (next-step.ts).
  const promptAlreadyPasted = !!latestAnalysis?.promptId && latestAnalysis.promptId === pastedPromptId
  const watchLabel = nextStepLabel({
    needsSetup,
    pastedJustNow: sentFlash,
    watchedSourceMessage,
    watchedWindowName,
    isPaused,
    thinking: analyzing || avatarState === 'thinking',
    voicePreparing,
    promptAlreadyPasted,
    analysis: latestAnalysis,
  })

  const stayOnLabel = !stayOn ? null
    : stayOnState === 'error' ? stayOnMessage ?? 'Stay-on mic stopped.'
    : !watchedWindowName ? 'Stay-on mic: waiting until I watch your coding agent'
    : stayOnState === 'hearing' ? 'Hearing you...'
    : stayOnState === 'working' ? 'thinking...'
    : stayOnState === 'listening' ? 'Stay-on mic: listening (audio stays on this computer)'
    : 'Stay-on mic: starting...'
  const micLabel = micState === 'listening' ? 'listening...'
    : micState === 'transcribing' ? 'transcribing...'
    : micState === 'answering' ? 'thinking...'
    : micError ? micError
    : stayOnLabel ? stayOnLabel
    : !WAKE_WORD_AVAILABLE ? null
    : listenIndicator === 'heard' ? 'Yes? Ask your question...'
    : listenIndicator === 'error' && listenMessage ? listenMessage
    : stayOnLabel

  // What is going on, for the robot's animation (robot-animation.ts maps it).
  const analysing = analyzing || avatarState === 'thinking' || micState === 'transcribing' || micState === 'answering'
  const robotSituation: RobotSituation = {
    dragging,
    dragDirection,
    analysing,
    voicePreparing,
    handoffOpen: !!latestAnalysis?.needsHumanJudgment && !resolvedHandoffsRef.current.isResolved(latestAnalysis),
    agentWorking: !!watchedWindowName && latestAnalysis?.terminalState === 'working',
    promptReady: !!watchedWindowName && !sentFlash && !promptAlreadyPasted && !!latestAnalysis?.nextPrompt?.trim(),
    needsUser: needsSetup || !!watchedSourceMessage || latestAnalysis?.terminalState === 'permission_prompt',
    paused: isPaused,
  }
  const robot = currentAnimation(robotSituation, reaction, Date.now())
  const glow = robotGlow({
    listening: micState === 'listening',
    speaking: avatarState === 'speaking',
    thinking: analysing,
    watching: !!watchedWindowName,
    alignment,
  })

  return (
    <div style={S.root} role="main" aria-label="MyBuildy robot">
      <h1 className="sr-only">MyBuildy</h1>
      <div style={S.drag} />

      <div
        ref={mascotWrapRef}
        style={S.mascotWrap}
        onClick={onOrbClick}
        onContextMenu={(e) => { e.preventDefault(); openPicker() }}
        title="Click to interact — right-click to show MyBuildy your coding agent"
      >
        <Mascot
          animation={robot.animation}
          startedAt={robot.startedAt}
          effect={robot.effect}
          size={120}
          glow={glow}
          voice={micState === 'listening' ? 'listening' : avatarState === 'speaking' ? 'speaking' : null}
          showAlertBadge={showAlertBadge}
        />
      </div>

      <div
        style={S.watchLabel}
        title={watchedWindowName ? `${watchLabel}\nWatching: ${watchedWindowName}` : watchLabel}
        data-testid="robot-next-step"
        data-window={watchedWindowName ?? ''}
      >
        {watchLabel}
      </div>

      {/* Control pill */}
      <div style={S.pill} className="robot-bar">
        <Btn icon={stopIcon} onClick={onStop} active={false} title="Stop" />
        <Btn icon={isMuted ? muteOnIcon : muteOffIcon} onClick={onMute} active={isMuted} title={isMuted ? 'Unmute' : 'Mute'} />
        <Btn icon={isPaused ? playIcon : pauseIcon} onClick={onPause} active={isPaused} title={isPaused ? 'Resume' : 'Pause'} />
        <Btn icon={quietIcon} onClick={onQuiet} active={isQuietMode} title={isQuietMode ? 'Normal' : 'Quiet'} />
        <div style={S.pillDivider} />
        {/* The mic is always here: it records (on this computer, or ElevenLabs), or explains why it can't. */}
        <MicBtn
          micState={micState}
          onClick={onMicToggle}
          disabled={!micButton.canRecord}
          explain={micButton.explain}
          indicator={listenIndicator}
          indicatorTitle={listenIndicatorTitle(listenIndicator, listenMessage)}
        />
        <Btn icon={showLastIcon} onClick={onShowLast} active={false} title="Show last guidance" />
        <Btn icon={monitorIcon} onClick={openPicker} active={false} title="Show MyBuildy your coding agent" />
        <Btn icon={gearIcon} onClick={onSettings} active={false} title="Settings" />
        {/* Get it off the screen: Hide first, then a gap, then Quit (hard to hit by accident). */}
        <div style={S.pillDivider} />
        <Btn icon={eyeOffIcon} onClick={onHide} active={false} title={hideButtonTitle(window.mybuildy.platform)} />
        <div style={S.quitGap} />
        <Btn icon={quitIcon} onClick={() => setConfirmQuit(true)} active={false} title="Quit MyBuildy" />
      </div>

      {/* Stay-on mic: talk without clicking. Off by default. */}
      <button
        type="button"
        data-testid="stay-on-toggle"
        aria-pressed={stayOn}
        onClick={() => {
          if (!stayOn && (listenModel === 'missing' || listenModel === 'failed')) { setMicError(STAY_ON_NEEDS_LOCAL_MESSAGE); return }
          setStayOn(!stayOn)
          setStayOnMessage(null)
        }}
        title={stayOn ? 'Turn off the stay-on mic' : 'Stay-on mic: keep talking, I listen and answer. Audio stays on this computer.'}
        style={{ ...S.stayOnToggle, ...(stayOn ? S.stayOnToggleOn : {}) }}
      >
        {stayOn ? 'Stay-on mic: on' : 'Stay-on mic: off'}
      </button>

      {/* Robot size, shown briefly while zooming (Ctrl/Cmd + scroll wheel) */}
      {sizeToast && <div style={S.sizeToast} role="status">{sizeToast}</div>}

      {/* The computer's voice is speaking because ElevenLabs failed: say so, and why */}
      {voiceFallback && voiceNoticeDismissed !== voiceFallback.code && (
        <div style={S.voiceNotice} role="alert" data-testid="voice-fallback">
          <div style={S.voiceNoticeTitle}>{voiceFallback.headline}</div>
          <div style={S.voiceNoticeReason}>{voiceFallback.reason}</div>
          <div style={S.voiceNoticeButtons}>
            <button style={S.voiceNoticeButton} onClick={() => window.mybuildy.openSettings()}>Open Settings</button>
            <button style={S.voiceNoticeDismiss} onClick={() => setVoiceNoticeDismissed(voiceFallback.code)}>OK</button>
          </div>
        </div>
      )}

      {/* A newer MyBuildy was found when the app opened: nothing happens until a click */}
      {updateNotice && (() => {
        const view = updateNoticeView(updateNotice)
        return (
          <div style={S.updateNotice} role="status" data-testid="update-notice">
            <div style={S.voiceNoticeTitle}>{view.title}</div>
            {view.notes && <div style={S.updateNotes}>{view.notes}</div>}
            {view.status && <div style={S.voiceNoticeReason}>{view.status}</div>}
            <div style={S.voiceNoticeButtons}>
              {view.primary && (
                <button
                  style={S.voiceNoticeButton}
                  onClick={() => (view.primary!.action === 'download' ? window.mybuildy.update.download() : window.mybuildy.update.install())}
                >{view.primary.label}</button>
              )}
              <button style={S.voiceNoticeDismiss} onClick={() => { setUpdateNotice(null); window.mybuildy.update.dismiss() }}>Later</button>
            </div>
          </div>
        )
      })()}

      {/* Hide: how to bring him back, before he goes */}
      {hiding && <div style={S.hideNotice} role="alert">{robotHiddenMessage(window.mybuildy.platform)}</div>}

      {/* Quit asks first */}
      {confirmQuit && (
        <div style={S.picker} role="dialog" aria-labelledby="quit-title">
          <div id="quit-title" style={S.noticeTitle}>Quit MyBuildy?</div>
          <div style={S.noticeText}>This stops watching and closes MyBuildy, including the robot and the guidance panel.</div>
          <div style={S.noticeButtons}>
            <button onClick={() => setConfirmQuit(false)} style={S.noticeCancel} autoFocus>Cancel</button>
            <button onClick={() => window.mybuildy.robot.quitApp()} style={S.noticeContinue}>Quit</button>
          </div>
        </div>
      )}

      {/* Mic state indicator */}
      {micLabel && (
        <div style={{
          ...S.micBadge,
          color: micError ? '#FF453A' : '#FF6B2B',
          animation: micState !== 'idle' && !micError ? 'pulse 1.2s ease-in-out infinite' : 'none',
        }}>
          {micLabel}
        </div>
      )}

      {/* Window picker — full-window overlay (guidance lives in its own window now) */}
      {showWindowPicker && (
        <div style={S.picker}>
          <div style={S.pickerHead}>Show MyBuildy your coding agent</div>
          <div style={S.pickerScroll}>
            {windowList.map((w) => (
              <button key={w.id} data-window-id={w.id} data-window-name={w.name} onClick={() => pickWindow(w.id, w.name)} style={S.pickerRow}>
                <img src={`data:image/jpeg;base64,${w.thumbnailBase64}`} style={S.pickerThumb} alt="" />
                <span style={S.pickerName}>{trunc(w.name, 28)}</span>
              </button>
            ))}
          </div>
          <button onClick={() => setShowWindowPicker(false)} style={S.pickerCancel}>Cancel</button>
        </div>
      )}

      {/* One-time privacy disclosure — shown before the FIRST watch ever starts */}
      {pendingPick && (
        <div style={S.picker}>
          <div style={S.noticeTitle}>Before MyBuildy starts watching</div>
          <div style={S.noticeText}>{CAPTURE_NOTICE_MESSAGE}</div>
          <div style={S.noticeButtons}>
            <button onClick={onCaptureNoticeCancel} style={S.noticeCancel}>Cancel</button>
            <button onClick={() => void onCaptureNoticeContinue()} style={S.noticeContinue}>Continue</button>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Small control button ────────────────────────────────────────────────────

function Btn({ icon, onClick, active, title }: { icon: string; onClick: () => void; active: boolean; title: string }) {
  return (
    <button
      onClick={onClick}
      className={`robot-btn${active ? ' is-active' : ''}`}
      style={S.btn}
      title={title}
      aria-label={title}
      dangerouslySetInnerHTML={{ __html: icon }}
    />
  )
}

// ─── Mic button (click to start, click to stop) ─────────────────────────────

function listenIndicatorTitle(state: ListenIndicator, message: string | null): string {
  if (!WAKE_WORD_AVAILABLE) return WAKE_WORD_COMING_SOON_HINT
  if (state === 'error') return message ?? 'Listening stopped.'
  if (state === 'heard') return 'Heard "Hey Buildy" — ask your question'
  if (state === 'working') return 'Working on what you asked'
  if (state === 'starting') return 'Starting to listen for "Hey Buildy"'
  return 'Listening for "Hey Buildy" (on this computer). Turn off in Settings > Voice.'
}

function MicBtn({ micState, onClick, disabled, explain, indicator, indicatorTitle }: {
  micState: MicState; onClick: () => void; disabled: boolean; explain: string | null
  indicator: ListenIndicator; indicatorTitle: string
}) {
  const isActive = micState === 'listening'
  const isBusy = micState === 'transcribing' || micState === 'answering'

  return (
    <span style={S.micWrap}>
    <button
      onClick={isBusy ? undefined : onClick}
      className="robot-btn"
      style={{
        ...S.btn,
        ...(isActive ? S.micActive : isBusy ? S.micBusy : {}),
        opacity: disabled ? 0.3 : 1,
        cursor: disabled || isBusy ? 'not-allowed' : 'pointer',
      }}
      title={
        isActive ? 'Click to stop'
        : isBusy ? 'Processing...'
        : disabled ? (explain ?? 'Ask out loud once MyBuildy is watching your coding agent')
        : 'Click to talk'
      }
      dangerouslySetInnerHTML={{ __html: micIcon }}
    />
    {/* Wake word listening: a dot on the mic (takes no room on the bar). */}
    {indicator !== 'off' && (
      <span
        data-testid="wake-indicator"
        data-state={indicator}
        role="status"
        aria-label={indicatorTitle}
        title={indicatorTitle}
        style={{ ...S.wakeDot, ...(indicator === 'error' ? S.wakeDotError : indicator === 'heard' || indicator === 'working' ? S.wakeDotHeard : {}) }}
      />
    )}
    </span>
  )
}

// ─── SVG icons ───────────────────────────────────────────────────────────────

const stopIcon = '<svg width="18" height="18" viewBox="0 0 8 8" fill="currentColor"><rect width="8" height="8" rx="1.5"/></svg>'
const muteOffIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M19 4.9a10 10 0 010 14.1M15.5 8.5a5 5 0 010 7"/></svg>'
const muteOnIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/></svg>'
const pauseIcon = '<svg width="18" height="18" viewBox="0 0 8 8" fill="currentColor"><rect x="0" y="0" width="2.5" height="8" rx="0.5"/><rect x="5.5" y="0" width="2.5" height="8" rx="0.5"/></svg>'
const playIcon = '<svg width="18" height="18" viewBox="0 0 8 8" fill="currentColor"><polygon points="1,0 8,4 1,8"/></svg>'
const quietIcon = '<svg width="18" height="18" viewBox="0 0 10 10"><text x="5" y="8" text-anchor="middle" font-size="8" font-weight="700" fill="currentColor">Q</text></svg>'
const micIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="9" y="1" width="6" height="12" rx="3"/><path d="M19 10v2a7 7 0 01-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>'
const monitorIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>'
// Message-square (lucide-style) — re-show the last guidance panel.
const showLastIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>'
const eyeOffIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>'
const quitIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>'
// How long the "Buildy is hidden…" line shows before the robot goes.
const HIDE_NOTICE_MS = 2500
const gearIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>'

function trunc(t: string, n: number): string { return t.length > n ? t.slice(0, n - 1) + '\u2026' : t }

// ─── Styles ──────────────────────────────────────────────────────────────────

const S = {
  root: {
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'center',
    justifyContent: 'center',
    height: '100%',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
    padding: '0 10px 10px',
    gap: 0,
    background: 'transparent',
  },
  mascotWrap: {
    cursor: 'pointer',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
    // Drag the whole window from the mascot; the button pill opts out below.
    WebkitAppRegion: 'drag' as unknown as string,
  },
  drag: {
    width: '100%',
    height: 14,
    WebkitAppRegion: 'drag' as unknown as string,
    cursor: 'grab',
    flexShrink: 0,
  },
  watchLabel: {
    marginTop: 4,
    // The "Next:" line: bright, on a dark backing, readable at every robot size.
    fontSize: 13,
    fontWeight: 600,
    color: 'rgba(255,255,255,0.95)',
    background: 'rgba(28,28,30,0.82)',
    padding: '3px 9px',
    borderRadius: 8,
    letterSpacing: '0.01em',
    textAlign: 'center' as const,
    maxWidth: 250,
    lineHeight: 1.3,
    flexShrink: 0,
    textShadow: '0 2px 10px rgba(0,0,0,0.9)',
    // Wrap long text, then truncate at 3 lines (no mid-word cutoff with "...")
    overflowWrap: 'break-word' as const,
    wordBreak: 'break-word' as const,
    display: '-webkit-box',
    WebkitLineClamp: 3,
    WebkitBoxOrient: 'vertical' as const,
    overflow: 'hidden',
  },
  pill: {
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    marginTop: 8,
    background: BAR_BACKGROUND_CSS, // near-solid dark bar (robot-theme.ts, contrast-tested)
    backdropFilter: 'blur(12px)',
    WebkitBackdropFilter: 'blur(12px)',
    borderRadius: 999,
    padding: '7px 9px',
    boxShadow: '0 2px 12px rgba(0,0,0,0.35)',
    flexShrink: 0,
    // Keep buttons clickable — exclude the pill from the window drag region.
    WebkitAppRegion: 'no-drag' as unknown as string,
    // Icon colours for .robot-btn (global.css), from the contrast-tested theme.
    ['--robot-icon' as string]: ICON_COLOR,
    ['--robot-icon-hover' as string]: ICON_HOVER_COLOR,
    ['--robot-icon-hover-bg' as string]: ICON_HOVER_BACKGROUND_CSS,
  },
  stayOnToggle: {
    marginTop: 6,
    padding: '3px 10px',
    borderRadius: 12,
    border: '1px solid rgba(255,255,255,0.25)',
    background: BAR_BACKGROUND_CSS,
    color: ICON_COLOR,
    fontSize: 11,
    cursor: 'pointer',
  },
  stayOnToggleOn: {
    border: '1px solid #FF6B2B',
    color: '#FF6B2B',
  },
  quitGap: {
    width: 6,
    flexShrink: 0,
  },
  voiceNotice: {
    marginTop: 6,
    maxWidth: 310,
    padding: '8px 12px',
    borderRadius: 12,
    background: 'rgba(28,28,30,0.95)',
    border: '1px solid rgba(255,159,10,0.6)',
    color: '#F2F2F7',
    fontSize: 12,
    lineHeight: 1.35,
  },
  updateNotice: {
    marginTop: 6,
    maxWidth: 310,
    padding: '8px 12px',
    borderRadius: 12,
    background: 'rgba(28,28,30,0.95)',
    border: '1px solid rgba(255,159,10,0.6)',
    color: '#F2F2F7',
    fontSize: 12,
    lineHeight: 1.35,
  },
  updateNotes: {
    marginTop: 3,
    color: '#D1D1D6',
    maxHeight: 110,
    overflowY: 'auto' as const,
    whiteSpace: 'pre-wrap' as const,
  },
  voiceNoticeTitle: {
    fontWeight: 700,
  },
  voiceNoticeReason: {
    marginTop: 3,
    color: '#D1D1D6',
  },
  voiceNoticeButtons: {
    display: 'flex',
    gap: 8,
    marginTop: 6,
  },
  voiceNoticeButton: {
    background: '#FF9F0A',
    color: '#1C1C1E',
    border: 'none',
    borderRadius: 8,
    padding: '3px 10px',
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
  },
  voiceNoticeDismiss: {
    background: 'transparent',
    color: '#F2F2F7',
    border: '1px solid rgba(255,255,255,0.3)',
    borderRadius: 8,
    padding: '3px 10px',
    fontSize: 12,
    cursor: 'pointer',
  },
  hideNotice: {
    marginTop: 6,
    maxWidth: 300,
    fontSize: 12,
    fontWeight: 600,
    lineHeight: 1.35,
    textAlign: 'center' as const,
    color: '#F2F2F7',
    background: 'rgba(28,28,30,0.95)',
    padding: '6px 12px',
    borderRadius: 12,
  },
  sizeToast: {
    marginTop: 6,
    fontSize: 12,
    fontWeight: 600,
    color: '#F2F2F7',
    background: 'rgba(28,28,30,0.92)',
    padding: '3px 10px',
    borderRadius: 999,
  },
  pillDivider: {
    width: 1,
    height: 14,
    background: 'rgba(255,255,255,0.22)',
    margin: '0 2px',
    flexShrink: 0,
  },
  btn: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 26,
    height: 28,
    borderRadius: 8,
    border: 'none',
    cursor: 'pointer',
    padding: 0,
    // colour, hover and active looks: .robot-btn in global.css
  },
  micWrap: { position: 'relative' as const, display: 'flex', flexShrink: 0 },
  wakeDot: {
    position: 'absolute' as const, top: 2, right: 2, pointerEvents: 'none' as const,
    width: 7, height: 7, borderRadius: 4, background: '#FF453A', animation: 'pulse 1.6s ease-in-out infinite',
  },
  wakeDotHeard: { background: '#30D158' },
  wakeDotError: { background: '#8E8E93', animation: 'none' },
  micActive: {
    background: 'rgba(255,69,58,0.25)',
    color: '#FF453A',
  },
  micBusy: {
    background: 'rgba(255,159,10,0.15)',
    color: '#FF9F0A',
  },
  micBadge: {
    marginTop: 4,
    fontSize: 9,
    fontWeight: 600,
    letterSpacing: '0.03em',
    textAlign: 'center' as const,
    maxWidth: 260,
  },
  picker: {
    // Full-window overlay — the compact mascot window has no room to stack it.
    position: 'fixed' as const,
    inset: 0,
    background: 'rgba(20,20,22,0.97)',
    border: '1px solid rgba(255,255,255,0.08)',
    borderRadius: 14,
    padding: 12,
    display: 'flex',
    flexDirection: 'column' as const,
    backdropFilter: 'blur(24px)',
    WebkitBackdropFilter: 'blur(24px)',
    boxShadow: '0 4px 24px rgba(0,0,0,0.45)',
    animation: 'bubbleIn 0.2s ease-out',
    zIndex: 50,
    WebkitAppRegion: 'no-drag' as unknown as string,
  },
  pickerHead: {
    fontSize: 10,
    fontWeight: 600,
    color: 'rgba(255,255,255,0.5)',
    marginBottom: 6,
    letterSpacing: '0.02em',
  },
  pickerScroll: {
    display: 'flex',
    flexDirection: 'column' as const,
    gap: 2,
    flex: 1,
    minHeight: 0,
    overflowY: 'auto' as const,
  },
  pickerRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '4px 6px',
    borderRadius: 8,
    cursor: 'pointer',
    background: 'rgba(255,255,255,0.03)',
    border: '1px solid rgba(255,255,255,0.04)',
    textAlign: 'left' as const,
    width: '100%',
    transition: 'background 0.1s',
  },
  pickerThumb: {
    width: 44,
    height: 28,
    borderRadius: 4,
    objectFit: 'cover' as const,
    flexShrink: 0,
    border: '1px solid rgba(255,255,255,0.06)',
  },
  pickerName: {
    fontSize: 10,
    color: 'rgba(255,255,255,0.6)',
    lineHeight: 1.3,
  },
  pickerCancel: {
    marginTop: 4,
    fontSize: 9,
    color: 'rgba(255,255,255,0.2)',
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    width: '100%',
    textAlign: 'center' as const,
    padding: 3,
  },
  noticeTitle: {
    fontSize: 12,
    fontWeight: 700,
    color: 'rgba(255,255,255,0.9)',
    marginBottom: 6,
  },
  noticeText: {
    flex: 1,
    fontSize: 11,
    color: 'rgba(255,255,255,0.7)',
    lineHeight: 1.5,
    overflowY: 'auto' as const,
  },
  noticeButtons: {
    display: 'flex',
    gap: 6,
    marginTop: 8,
  },
  noticeCancel: {
    flex: 1,
    fontSize: 11,
    padding: '6px 8px',
    borderRadius: 8,
    background: 'rgba(255,255,255,0.06)',
    border: '1px solid rgba(255,255,255,0.1)',
    color: 'rgba(255,255,255,0.7)',
    cursor: 'pointer',
  },
  noticeContinue: {
    flex: 1,
    fontSize: 11,
    fontWeight: 600,
    padding: '6px 8px',
    borderRadius: 8,
    background: '#FF6B2B',
    border: 'none',
    color: '#fff',
    cursor: 'pointer',
  },
}
