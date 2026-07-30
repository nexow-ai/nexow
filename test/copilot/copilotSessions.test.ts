// The session registry is what lets multiple Copilot conversations run at once: each
// run writes into its own session, so opening/starting another never interrupts it.
// These tests pin the registry contract and the widget-generation serialization lock.
import { describe, it, expect, beforeEach } from 'vitest'
import { effectScope, computed } from 'vue'
import {
  abortAllRuns,
  ensureSession,
  getSession,
  dropSessionIfIdle,
  isSessionRunning,
  runningIds,
  markRunning,
  markStopped,
  resetSessions
} from '~/copilot/copilotSessions'

const msg = (id: string) => ({ id, role: 'user' as const, parts: [{ type: 'text' as const, text: 'hi' }] })

beforeEach(() => {
  resetSessions()
})

describe('copilotSessions registry', () => {
  it('creates a session once and returns the same instance thereafter', () => {
    const a = ensureSession('c1')
    const b = ensureSession('c1')
    expect(a).toBe(b)
    expect(getSession('c1')).toBe(a)
    expect(a.status.value).toBe('ready')
    expect(a.controller).toBeNull()
  })

  it('seeds an idle session but never overwrites a running one', () => {
    const s = ensureSession('c1', { messages: [msg('m1')] })
    expect(s.messages.value).toHaveLength(1)

    // Idle → seed refreshes the transcript.
    ensureSession('c1', { messages: [msg('m1'), msg('m2')] })
    expect(s.messages.value).toHaveLength(2)

    // Running → seed is ignored (a live run owns the transcript).
    s.controller = new AbortController()
    ensureSession('c1', { messages: [] })
    expect(s.messages.value).toHaveLength(2)
  })

  it('dropSessionIfIdle removes only empty, idle scratch sessions', () => {
    ensureSession('empty')
    dropSessionIfIdle('empty')
    expect(getSession('empty')).toBeUndefined()

    const withMsg = ensureSession('kept', { messages: [msg('m1')] })
    dropSessionIfIdle('kept')
    expect(getSession('kept')).toBe(withMsg)

    const running = ensureSession('busy')
    running.controller = new AbortController()
    dropSessionIfIdle('busy')
    expect(getSession('busy')).toBe(running)
  })

  it('tracks running ids reactively for the header pulse / history badge', () => {
    const scope = effectScope()
    const anyRunning = scope.run(() => computed(() => runningIds.size > 0))!
    const c1Running = scope.run(() => computed(() => isSessionRunning('c1')))!

    expect(anyRunning.value).toBe(false)
    markRunning('c1')
    expect(anyRunning.value).toBe(true)
    expect(c1Running.value).toBe(true)
    markStopped('c1')
    expect(anyRunning.value).toBe(false)
    expect(c1Running.value).toBe(false)
    scope.stop()
  })

  // The panel's `messages`/`status` computeds resolve through getSession(). On a
  // reload that restores an activeId they evaluate BEFORE hydrate()/the first send has
  // registered the session, so they touch no session ref — without reactive membership
  // they cache that empty answer forever and the panel stays frozen on the empty state
  // while sends run underneath it.
  it('re-evaluates readers that resolved before the session existed', () => {
    const scope = effectScope()
    const view = scope.run(() => computed(() => getSession('c1')?.messages.value ?? []))!

    // Reader latches on while the registry has no such session.
    expect(view.value).toEqual([])

    const s = ensureSession('c1', { messages: [msg('m1')] })
    expect(view.value).toHaveLength(1)

    // Once resolved it tracks the session's own ref as before.
    s.messages.value = [msg('m1'), msg('m2')]
    expect(view.value).toHaveLength(2)

    // …and a removal is seen too, rather than serving the dropped session.
    s.messages.value = []
    dropSessionIfIdle('c1')
    expect(getSession('c1')).toBeUndefined()
    expect(view.value).toEqual([])
    scope.stop()
  })

  it('resetSessions aborts every in-flight run and clears the registry', () => {
    const s1 = ensureSession('c1')
    s1.controller = new AbortController()
    markRunning('c1')
    const aborted = s1.controller.signal
    ensureSession('c2')

    resetSessions()

    expect(aborted.aborted).toBe(true)
    expect(getSession('c1')).toBeUndefined()
    expect(getSession('c2')).toBeUndefined()
    expect(runningIds.size).toBe(0)
  })

  // App Lock's hook. The distinction from resetSessions is the whole point: a lock
  // stops the app acting, it doesn't throw away what the user was working on.
  it('abortAllRuns stops every in-flight run but keeps the conversations', () => {
    const running = ensureSession('c1', { messages: [msg('m1')] })
    running.controller = new AbortController()
    const aborted = running.controller.signal
    const idle = ensureSession('c2', { messages: [msg('m2')] })

    abortAllRuns()

    expect(aborted.aborted).toBe(true)
    // Transcripts, sessions and the idle conversation are all untouched — each run's
    // own abort handler is what marks its partial turn done and persists it.
    expect(getSession('c1')).toBe(running)
    expect(running.messages.value).toHaveLength(1)
    expect(getSession('c2')).toBe(idle)
  })

  it('abortAllRuns is safe with nothing running', () => {
    ensureSession('c1')
    expect(() => abortAllRuns()).not.toThrow()
    expect(getSession('c1')?.controller).toBeNull()
  })
})
