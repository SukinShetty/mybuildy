import { describe, it, expect } from 'vitest'
import { routeSpokenTask, questionForTask, goalSavedReply } from './spoken-task'

describe('routeSpokenTask', () => {
  it.each([
    'my goal is to build an invoice app for freelancers',
    'My goal is to build an invoice app for freelancers.',
    'Set the goal to build an invoice app for freelancers',
    'change my goal to build an invoice app for freelancers',
    'The goal is to build an invoice app for freelancers',
  ])('set the goal: %s', (said) => {
    expect(routeSpokenTask(said)).toEqual({ kind: 'set-goal', goalText: 'build an invoice app for freelancers' })
  })

  it('set the goal with nothing after it asks what the goal is', () => {
    expect(routeSpokenTask('Set my goal.')).toEqual({ kind: 'set-goal', goalText: '' })
  })

  it('"what is my goal" is a question, not a new goal', () => {
    expect(routeSpokenTask('What is my goal?')).toEqual({ kind: 'ask', question: 'What is my goal?' })
  })

  it.each(['What next?', "What's next?", 'So what should I do next?', 'What do I do now?', 'Next step'])('what next: %s', (said) => {
    expect(routeSpokenTask(said)).toEqual({ kind: 'what-next' })
  })

  it.each(['Is it done?', 'Is it finished yet?', 'Did it finish?', 'Are we done?', 'Is it ready to ship?'])('is it done: %s', (said) => {
    expect(routeSpokenTask(said)).toEqual({ kind: 'is-it-done' })
  })

  it.each(['Explain this error', 'Can you explain the error?', 'What does this error mean?', 'What went wrong?'])('explain this error: %s', (said) => {
    expect(routeSpokenTask(said)).toEqual({ kind: 'explain-error' })
  })

  it('other questions go to the normal question flow', () => {
    expect(routeSpokenTask('Why is the login page slow?')).toEqual({ kind: 'ask', question: 'Why is the login page slow?' })
  })

  it.each(['', '   ', 'you', 'Thank you.', '[BLANK_AUDIO]', 'hmm'])('silence, noise and single words do nothing: %s', (said) => {
    expect(routeSpokenTask(said)).toEqual({ kind: 'none' })
  })

  it('task questions ask about the screen, in plain words', () => {
    expect(questionForTask({ kind: 'what-next' })).toMatch(/next/i)
    expect(questionForTask({ kind: 'is-it-done' })).toMatch(/goal/)
    expect(questionForTask({ kind: 'explain-error' })).toMatch(/plain words/)
    expect(questionForTask({ kind: 'ask', question: 'Hello there' })).toBe('Hello there')
    expect(questionForTask({ kind: 'set-goal', goalText: 'x' })).toBeNull()
    expect(goalSavedReply('a shop')).toContain('a shop')
  })
})
