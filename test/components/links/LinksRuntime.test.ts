import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'

// Capture what the runtime hands the routing hub, and what the shared frame router
// gets, so the iframe handshake can be driven by hand.
const registerLink = vi.fn()
const unregisterLink = vi.fn()
const emitFromLink = vi.fn()
vi.mock('~/composables/links/useWidgetBus', () => ({
  useWidgetBus: () => ({ registerLink, unregisterLink, emitFromLink })
}))

let handle: ((e: MessageEvent) => void) | null = null
vi.mock('~/widgets/hostMessageRouter', () => ({
  registerFrameHandler: (c: { handle: (e: MessageEvent) => void }) => {
    handle = c.handle
    return () => { handle = null }
  }
}))

import LinksRuntime from '~/components/links/LinksRuntime.vue'

type Posted = Record<string, unknown>

/** Mount a wire runtime and take over its iframe's postMessage. */
async function mountRuntime(linkId = 'l1', code = 'export function connect(){}') {
  const wrapper = await mountSuspended(LinksRuntime, { props: { linkId, code } })
  const el = wrapper.find('iframe').element as HTMLIFrameElement
  const posted: Posted[] = []
  Object.defineProperty(el, 'contentWindow', {
    configurable: true,
    value: { postMessage: (m: Posted) => { posted.push(m) } }
  })
  const feed = registerLink.mock.calls.at(-1)?.[1] as (
    from: 'A' | 'B', topic: string, payload: unknown, trace?: string
  ) => void
  const ready = () => handle?.({ source: el.contentWindow, data: { __nexow: true, type: 'ready' } } as unknown as MessageEvent)
  return { wrapper, posted, feed, ready, el }
}

describe('LinksRuntime', () => {
  beforeEach(() => {
    registerLink.mockClear()
    unregisterLink.mockClear()
    emitFromLink.mockClear()
  })

  it('renders a hidden, script-sandboxed iframe for the wire', async () => {
    const wrapper = await mountSuspended(LinksRuntime, {
      props: { linkId: 'l1', code: 'export function connect(){}' }
    })
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    expect(iframe.classes()).toContain('hidden')
  })

  it('unmounts cleanly (tears down its message listener + bus registration)', async () => {
    const wrapper = await mountSuspended(LinksRuntime, {
      props: { linkId: 'l2', code: 'export function connect(){}' }
    })
    expect(() => wrapper.unmount()).not.toThrow()
  })

  // Registering at setup rather than on 'ready' is what makes the FIRST event survive —
  // the one a user fires by going straight from generating a wire to trying it.
  it('registers with the hub before its iframe has handshaked', async () => {
    const { wrapper } = await mountRuntime('l3')
    expect(registerLink).toHaveBeenCalledWith('l3', expect.any(Function))
    wrapper.unmount()
  })

  it('holds an event fired before the handshake and delivers it after', async () => {
    const { wrapper, posted, feed, ready } = await mountRuntime('l4')

    feed('A', 'symbol', 'BTC', 't1')
    expect(posted.filter((m) => m.type === 'link:in')).toHaveLength(0)

    ready()

    // init first, then the backlog — the frame must be booted before it is fed.
    expect(posted[0]).toMatchObject({ type: 'init', mode: 'link' })
    expect(posted).toContainEqual(
      expect.objectContaining({ type: 'link:in', from: 'A', topic: 'symbol', payload: 'BTC', trace: 't1' })
    )
    wrapper.unmount()
  })

  it('passes a later event straight through', async () => {
    const { wrapper, posted, feed, ready } = await mountRuntime('l5')
    ready()
    posted.length = 0

    feed('B', 'timeframe', '1h', 't2')
    expect(posted).toEqual([
      expect.objectContaining({ type: 'link:in', from: 'B', topic: 'timeframe', payload: '1h', trace: 't2' })
    ])
    wrapper.unmount()
  })

  // The trace is what lets the hub tell an onward hop from a bounce; dropping it here
  // would make every wire output look like a brand-new user action.
  it('carries the wire output and its trace back to the hub', async () => {
    const { wrapper, el, ready } = await mountRuntime('l6')
    ready()

    handle?.({
      source: el.contentWindow,
      data: { __nexow: true, type: 'link:out', to: 'B', topic: 'symbol', payload: 'ETH', trace: 't3' }
    } as unknown as MessageEvent)

    expect(emitFromLink).toHaveBeenCalledWith('l6', 'B', 'symbol', 'ETH', 't3')
    wrapper.unmount()
  })

  it('unregisters by identity, so a hand-over cannot drop the feed that replaced it', async () => {
    const { wrapper, feed } = await mountRuntime('l7')
    wrapper.unmount()
    expect(unregisterLink).toHaveBeenCalledWith('l7', feed)
  })
})
