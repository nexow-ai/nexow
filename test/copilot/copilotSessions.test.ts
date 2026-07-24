// The session registry is what lets multiple Copilot conversations run at once: each
// run writes into its own session, so opening/starting another never interrupts it.
// These tests pin the registry contract and the widget-generation serialization lock.
import { describe, it, expect, beforeEach } from 'vitest'
import { effectScope, computed } from 'vue'
import {
  ensureSession,
  getSession,
  dropSessionIfIdle,
  isSessionRunning,
  runningIds,
  markRunning,
  markStopped,
  resetSessions,
  withWidgetGenLock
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
})

describe('withWidgetGenLock', () => {
  it('serializes concurrent widget builds in call order', async () => {
    const order: string[] = []
    const gate = (label: string) =>
      withWidgetGenLock(async () => {
        order.push(`start:${label}`)
        await new Promise((r) => setTimeout(r, 5))
        order.push(`end:${label}`)
        return label
      })

    const [a, b] = await Promise.all([gate('A'), gate('B')])
    expect(a).toBe('A')
    expect(b).toBe('B')
    // B must not start until A has finished — no interleaving.
    expect(order).toEqual(['start:A', 'end:A', 'start:B', 'end:B'])
  })

  it('a failed build does not poison the queue', async () => {
    const failing = withWidgetGenLock(async () => {
      throw new Error('build failed')
    })
    await expect(failing).rejects.toThrow('build failed')

    const next = await withWidgetGenLock(async () => 'ok')
    expect(next).toBe('ok')
  })
})
