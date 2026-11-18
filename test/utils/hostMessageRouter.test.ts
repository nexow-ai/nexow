// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import { dispatch, registerFrameHandler } from '~/widgets/hostMessageRouter'

// Track registrations so each test cleans up the module-level singleton state.
const unregisters: Array<() => void> = []
function register(win: object, handle: (e: MessageEvent) => void) {
  const u = registerFrameHandler({ matches: (w) => w === win, handle })
  unregisters.push(u)
  return u
}
afterEach(() => {
  while (unregisters.length) unregisters.pop()!()
})

const msg = (source: object | null, data: unknown = { __nexow: true, type: 'ready' }) =>
  ({ source, data }) as unknown as MessageEvent

describe('hostMessageRouter', () => {
  it('routes a message only to the consumer that owns the source window', () => {
    const winA = {}
    const winB = {}
    const a = vi.fn()
    const b = vi.fn()
    register(winA, a)
    register(winB, b)

    dispatch(msg(winA))
    expect(a).toHaveBeenCalledTimes(1)
    expect(b).not.toHaveBeenCalled()
  })

  it('ignores foreign (non-__nexow) messages and messages with no source', () => {
    const win = {}
    const h = vi.fn()
    register(win, h)

    dispatch(msg(win, { type: 'vite:beforeUpdate' })) // no __nexow flag
    dispatch(msg(win, null))
    expect(() => dispatch(msg(null))).not.toThrow()
    expect(h).not.toHaveBeenCalled()
  })

  it('stops delivering after unregister', () => {
    const win = {}
    const h = vi.fn()
    const u = registerFrameHandler({ matches: (w) => w === win, handle: h })

    dispatch(msg(win))
    expect(h).toHaveBeenCalledTimes(1)

    u()
    dispatch(msg(win))
    expect(h).toHaveBeenCalledTimes(1) // no further deliveries
  })

  it('re-keys to the new contentWindow after a frame swap', () => {
    let current: object = {}
    const h = vi.fn()
    unregisters.push(registerFrameHandler({ matches: (w) => w === current, handle: h }))

    dispatch(msg(current))
    expect(h).toHaveBeenCalledTimes(1)

    // Frame swap: the iframe's contentWindow identity changes.
    current = {}
    dispatch(msg(current))
    expect(h).toHaveBeenCalledTimes(2)
  })
})

describe('origin check', () => {
  it('drops a message whose origin is not the frame’s own', () => {
    const win = {} as Window
    const handled: string[] = []
    const off = registerFrameHandler({
      matches: (w) => w === win,
      origin: () => 'https://abc.nexowsandbox.com',
      handle: (e) => handled.push(e.origin)
    })
    dispatch({ data: { __nexow: true }, source: win, origin: 'https://other.nexowsandbox.com' } as unknown as MessageEvent)
    dispatch({ data: { __nexow: true }, source: win, origin: 'https://abc.nexowsandbox.com' } as unknown as MessageEvent)
    expect(handled).toEqual(['https://abc.nexowsandbox.com'])
    off()
  })
})
