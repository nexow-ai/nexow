// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WIDGET_PERSISTENCE_SRC } from '~/widgets/sandbox/persistence'
import { BRIDGE_LISTENERS_SRC } from '~/widgets/sandbox/bridgeListeners'
import { BRIDGE_BOOT_SRC } from '~/widgets/sandbox/bridgeBoot'
import type { WidgetPersistenceFlushResult, WidgetPersistenceStatus } from '~/widgets/sandbox/types'

function frame() {
  const parent = { postMessage: vi.fn() }
  const pending = new Map<number, { resolve: (value: unknown) => void, reject: (error: Error) => void }>()
  const persistence = new Function('parent', 'pending', `let reqSeq = 0; ${WIDGET_PERSISTENCE_SRC}; return persistence;`)(parent, pending) as {
    flush: () => Promise<WidgetPersistenceFlushResult>
    status: () => Promise<WidgetPersistenceStatus>
  }
  let receive!: (event: { source: unknown, data: unknown }) => void
  const window = { addEventListener: (_type: string, callback: typeof receive) => { receive = callback } }
  // Exercise the real host-only response dispatcher without the unrelated DOM listeners.
  const dispatcher = BRIDGE_LISTENERS_SRC.slice(0, BRIDGE_LISTENERS_SRC.indexOf("window.addEventListener('pointerdown'"))
  new Function('window', 'parent', 'pending', dispatcher)(window, parent, pending)
  const reply = (reqId: number, payload: object, source: unknown = parent) => receive({ source, data: { __nexow: true, type: 'persistence:response', reqId, ...payload } })
  return { persistence, parent, pending, reply }
}
afterEach(() => vi.useRealTimers())

describe('sandbox persistence acknowledgments', () => {
  it('exposes an additive API while setState remains synchronous', () => {
    expect(BRIDGE_BOOT_SRC).toContain('state: widgetState, setState')
    expect(BRIDGE_BOOT_SRC).toContain('embed, store, persistence, theme')
    expect(BRIDGE_BOOT_SRC).toContain('function setState(patch)')
    expect(BRIDGE_BOOT_SRC).not.toContain('async function setState')
  })

  it('awaits the durability receipt and preserves pending remote sync status', async () => {
    const runtime = frame()
    const saved = runtime.persistence.flush()
    let resolved = false
    void saved.then(() => { resolved = true })
    await Promise.resolve()
    expect(resolved).toBe(false)
    expect(runtime.parent.postMessage).toHaveBeenCalledWith({ __nexow: true, type: 'persistence:request', reqId: 1, method: 'flush' }, '*')
    runtime.reply(1, { result: { durable: true, status: 'pending', message: 'Sync pending' } })
    await expect(saved).resolves.toEqual({ durable: true, status: 'pending', message: 'Sync pending' })
    expect(runtime.pending.size).toBe(0)
  })

  it('reads status without asserting a durability receipt', async () => {
    const runtime = frame()
    const status = runtime.persistence.status()
    runtime.reply(1, { result: { status: 'conflict', message: 'Review the other edit' } })
    await expect(status).resolves.toEqual({ status: 'conflict', message: 'Review the other edit' })
  })

  it('rejects failed local commits and invalid success receipts', async () => {
    const runtime = frame()
    const failed = runtime.persistence.flush()
    runtime.reply(1, { error: 'Local storage is full' })
    await expect(failed).rejects.toThrow('Local storage is full')
    const incomplete = runtime.persistence.flush()
    runtime.reply(2, { result: { status: 'saved' } })
    await expect(incomplete).rejects.toThrow('not been durably saved')
  })

  it('ignores replies from a nested frame and times out without a false saved result', async () => {
    vi.useFakeTimers()
    const runtime = frame()
    const pending = runtime.persistence.flush()
    const result = expect(pending).rejects.toThrow('still pending')
    runtime.reply(1, { result: { durable: true, status: 'saved' } }, {})
    expect(runtime.pending.size).toBe(1)
    await vi.advanceTimersByTimeAsync(15_000)
    await result
    expect(runtime.pending.size).toBe(0)
  })
})
