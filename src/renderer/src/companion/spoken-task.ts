// spoken-task.ts — pure: what a spoken request in the stay-on conversation asks
// MyBuildy to do. The words come from the on-device listening model; this file
// only reads text. Unit-tested in spoken-task.test.ts.
//
//   set-goal       "my goal is …", "set the goal to …", "change my goal to …"
//   what-next      "what next?", "what should I do next?"
//   is-it-done     "is it done?", "did it finish?", "is it ready to ship?"
//   explain-error  "explain this error", "what does this error mean?"
//   ask            anything else → the normal spoken-question flow
//   none           nothing useful was heard (empty, or a known whisper-on-noise phrase)
//
// Nothing here pastes, sends or presses Enter: a task only decides what Buildy
// looks at and says.

export type SpokenTask =
  | { kind: 'set-goal'; goalText: string }
  | { kind: 'what-next' }
  | { kind: 'is-it-done' }
  | { kind: 'explain-error' }
  | { kind: 'ask'; question: string }
  | { kind: 'none' }

/** Whisper sometimes writes these for silence or noise. Never act on them. */
const NOT_SPEECH = /^(\(|\[)?\s*(blank_audio|silence|music|inaudible|no speech|thank you|thanks for watching|you)\s*(\)|\])?[.!]*$/i

const plain = (text: string): string =>
  text.toLowerCase().replace(/[\u2019']/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()

// "set my goal to X", "my goal is X", "change the goal to X", "the goal is to X", "new goal: X"
const SET_GOAL = /^(?:please\s+)?(?:(?:set|change|update|make)\s+)?(?:my|the|our)?\s*(?:new\s+)?goal\s*(?:is|to|as|:)?\s*(?:to\s+)?(.+)$/i
const SET_GOAL_START = /^(?:please\s+)?(?:(?:set|change|update|make)\s+(?:my|the|our)?\s*(?:new\s+)?goal|(?:my|the|our)\s+(?:new\s+)?goal\s+(?:is|should be)|new goal)\b/i

export function routeSpokenTask(text: string): SpokenTask {
  const said = (text || '').trim()
  const w = plain(said)
  if (!w || NOT_SPEECH.test(said)) return { kind: 'none' }

  if (SET_GOAL_START.test(w)) {
    const m = SET_GOAL.exec(said.replace(/[\u2019]/g, "'"))
    const goalText = (m?.[1] ?? '').replace(/^[\s:,-]+/, '').replace(/[.!]+$/, '').trim()
    // "What is my goal?" is a question, not a new goal.
    if (/^(what|whats|which)\b/.test(w)) return { kind: 'ask', question: said }
    return { kind: 'set-goal', goalText: /^(is|to)?$/.test(plain(goalText)) ? '' : goalText }
  }

  if (
    /^(so |ok |okay |and )?(what|whats)( is|s)? (the )?next( step| thing)?( to do)?$/.test(w) ||
    /^(so |ok |okay |and )?(what|whats) (should|do|can) (i|we) do( next| now)?$/.test(w) ||
    /^(what|whats) next$/.test(w) ||
    /^next step$/.test(w) ||
    /^(what|whats) (should|do) (i|we) do next$/.test(w)
  ) return { kind: 'what-next' }

  if (
    /^(so |ok |okay )?(is|was) (it|this|that|everything) (done|finished|complete|completed|ready)( yet)?( to ship)?$/.test(w) ||
    /^(did|has) (it|the agent|claude|claude code) (finish|finished|complete|completed|work|worked)( it)?$/.test(w) ||
    /^are we (done|finished|ready)( yet| to ship)?$/.test(w) ||
    /^is it ready to ship$/.test(w)
  ) return { kind: 'is-it-done' }

  if (
    /\bexplain (this|the|that) error\b/.test(w) ||
    /\bwhat (does|is) (this|the|that) error( mean)?\b/.test(w) ||
    /\bwhat went wrong\b/.test(w) ||
    /^(why|what) (did|has) (it|this) (fail|failed|break|broke|broken)$/.test(w)
  ) return { kind: 'explain-error' }

  if (w.split(' ').length < 2 && !/^(stop|yes|no|help)$/.test(w)) return { kind: 'none' }
  return { kind: 'ask', question: said }
}

/**
 * The question sent to the normal spoken-question flow for a task that is
 * answered from the watched window. The flow takes a fresh screenshot, so the
 * answer uses what is on the coding agent's window now.
 */
export function questionForTask(task: SpokenTask): string | null {
  switch (task.kind) {
    case 'what-next':
      return 'What should I do next? Look at the coding agent on screen and tell me, in plain words, what just happened and the one next step. If there is a prompt I should give the agent, suggest it.'
    case 'is-it-done':
      return 'Is it done? Look at the coding agent on screen and compare it with my goal. Say plainly whether it is finished, what is still missing or broken, and whether it only says it is done without proof.'
    case 'explain-error':
      return 'Explain this error on the screen in plain words: what happened, whether it is serious, and what I should do next.'
    case 'ask':
      return task.question
    default:
      return null
  }
}

/** What Buildy says after saving a goal the user spoke (never repeats more than the goal). */
export function goalSavedReply(goalText: string): string {
  return `Got it. Your goal is now: ${goalText}. I'll check what your coding agent does against it.`
}

export const ASK_FOR_GOAL_REPLY = 'Sure. What do you want to build? Say "my goal is", then tell me.'
