import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { widgetTheme } from '~/widgets/theme'

// The bridge resolves data requests through useConnections; stub it so the tests
// stay focused on the message dispatch + host handshake (no real providers).
// runtimeConnFor returns a dummy connection so resolve() doesn't reject a keyed
// provider before a subscribe reaches the hub.
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    connections: { value: {} },
    runtimeConnFor: () => ({ providerId: 'binance', apiKey: 'k' })
  })
}))

// Mock the data hub so a subscribe never opens a real WebSocket/poll; capture the
// hub calls + hand back a controllable unsubscribe so pause/resume can be asserted.
const { hubSubscribeSpy, hubUnsub } = vi.hoisted(() => ({ hubSubscribeSpy: vi.fn(), hubUnsub: vi.fn() }))
vi.mock('~/connections/dataHub', () => ({
  hubSubscribe: (...args: unknown[]) => {
    hubSubscribeSpy(...args)
    return hubUnsub
  },
  hubHistory: vi.fn(async () => [])
}))

// The bridge also registers with the inter-widget routing hub; stub it so these
// tests don't pull in the Links store / fetch.
vi.mock('~/composables/links/useWidgetBus', () => ({
  useWidgetBus: () => ({
    registerBridge: vi.fn(),
    unregisterBridge: vi.fn(),
    registerLink: vi.fn(),
    unregisterLink: vi.fn(),
    publish: vi.fn(),
    emitFromLink: vi.fn()
  })
}))

function makeBridge() {
  const win = { postMessage: vi.fn() }
  const iframe = {
    contentWindow: win,
    getBoundingClientRect: () => ({ left: 10, top: 20 })
  } as unknown as HTMLIFrameElement
  const cb = {
    onContextMenu: vi.fn(),
    onDblClick: vi.fn(),
    onFocus: vi.fn(),
    onShortcutKey: vi.fn(),
    onLog: vi.fn(),
    onEmbed: vi.fn()
  }
  const bridge = useWidgetBridge({
    iframe: () => iframe,
    widgetId: () => 'w1',
    code: () => 'CODE',
    theme: () => widgetTheme(false),
    ...cb
  })
  const evt = (data: unknown) => ({ source: win, data }) as MessageEvent
  return { bridge, win, cb, evt }
}

describe('useWidgetBridge', () => {
  let h: ReturnType<typeof makeBridge>
  beforeEach(() => {
    h = makeBridge()
  })

  it('ignores messages from a foreign source', () => {
    h.bridge.onMessage({ source: {}, data: { __nexow: true, type: 'dblclick' } } as MessageEvent)
    expect(h.cb.onDblClick).not.toHaveBeenCalled()
  })

  it('ignores non-nexow messages', () => {
    h.bridge.onMessage(h.evt({ type: 'dblclick' }))
    expect(h.cb.onDblClick).not.toHaveBeenCalled()
  })

  it('boots the widget on the ready handshake (with restored state)', async () => {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'ready' }))
    // The init post is deferred by the (async) persisted-state read.
    await vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          __nexow: true,
          type: 'init',
          code: 'CODE',
          theme: widgetTheme(false),
          state: {}
        }),
        '*'
      )
    )
  })

  it('persists widget state from a state:set message (flushed on dispose)', async () => {
    const { getWidgetState } = await import('~/widgets/db')
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'state:set', state: { symbol: 'ETHUSDT' } }))
    // Debounced — flush it immediately by disposing the bridge.
    h.bridge.dispose()
    await vi.waitFor(async () => expect(await getWidgetState('w1')).toEqual({ symbol: 'ETHUSDT' }))
  })

  it('offsets forwarded contextmenu coords by the iframe rect', () => {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'contextmenu', x: 5, y: 6 }))
    expect(h.cb.onContextMenu).toHaveBeenCalledWith({ x: 15, y: 26 })
  })

  it('forwards dblclick and log/error', () => {
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'dblclick' }))
    expect(h.cb.onDblClick).toHaveBeenCalled()

    h.bridge.onMessage(h.evt({ __nexow: true, type: 'focus' }))
    expect(h.cb.onFocus).toHaveBeenCalled()

    h.bridge.onMessage(h.evt({ __nexow: true, type: 'keydown', key: 'l', altKey: false, shiftKey: false, metaKey: false, ctrlKey: false }))
    expect(h.cb.onShortcutKey).toHaveBeenCalledWith(expect.objectContaining({ key: 'l' }))

    h.bridge.onMessage(h.evt({ __nexow: true, type: 'log', level: 'warn', message: 'hi' }))
    expect(h.cb.onLog).toHaveBeenCalledWith(expect.objectContaining({ level: 'warn', message: 'hi' }))

    h.bridge.onMessage(h.evt({ __nexow: true, type: 'error', message: 'boom' }))
    expect(h.cb.onLog).toHaveBeenCalledWith(expect.objectContaining({ level: 'error', message: 'boom' }))
  })

  it('forwards valid media embeds and clears the host embed after invalid URLs', async () => {
    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 1,
      method: 'media',
      params: { url: 'https://youtu.be/M7lc1UVf-VE', title: 'Demo' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'iframe',
      provider: 'youtube',
      url: expect.stringContaining('/embed/M7lc1UVf-VE')
    })))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'embed:response', reqId: 1, result: expect.any(Object) }),
      '*'
    ))

    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 2,
      method: 'media',
      params: { url: 'https://example.com/not-a-video' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenLastCalledWith(null))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'embed:response', reqId: 2, error: expect.stringContaining('not an embeddable media source') }),
      '*'
    ))
  })

  it('forwards regular page URLs through the web embed method', async () => {
    h.bridge.onMessage(h.evt({
      __nexow: true,
      type: 'embed:request',
      reqId: 3,
      method: 'web',
      params: { url: 'https://tvgd.roundshot.com/bretaye/#/', title: 'Villars livecam' }
    }))

    await vi.waitFor(() => expect(h.cb.onEmbed).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'iframe',
      provider: 'web',
      url: 'https://tvgd.roundshot.com/bretaye/#/',
      sandbox: expect.stringContaining('allow-scripts')
    })))
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'embed:response', reqId: 3, result: expect.any(Object) }),
      '*'
    ))
  })

  describe('data pause/resume (off-screen freeze)', () => {
    beforeEach(() => {
      hubSubscribeSpy.mockClear()
      hubUnsub.mockClear()
    })

    const subscribe = (subId = 1) =>
      h.bridge.onMessage(h.evt({ __nexow: true, type: 'data:subscribe', subId, params: { symbol: 'BTCUSDT', interval: '1h' } }))

    it('opens one hub subscription per subscribe and tears it down on pause', () => {
      subscribe(1)
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1)
      h.bridge.pauseData()
      expect(hubUnsub).toHaveBeenCalledTimes(1)
    })

    it('re-subscribes and signals the widget (data:resume) on resume', () => {
      subscribe(1)
      h.bridge.pauseData()
      hubSubscribeSpy.mockClear()

      h.bridge.resumeData()
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1) // re-opened
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ __nexow: true, type: 'data:resume' }),
        '*'
      )
    })

    it('does not open an upstream for a subscribe that arrives while paused', () => {
      h.bridge.pauseData()
      subscribe(1)
      expect(hubSubscribeSpy).not.toHaveBeenCalled()

      h.bridge.resumeData()
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(1)
    })

    it('a double pause/resume is idempotent', () => {
      subscribe(1)
      h.bridge.pauseData()
      h.bridge.pauseData()
      expect(hubUnsub).toHaveBeenCalledTimes(1)
      h.bridge.resumeData()
      h.bridge.resumeData()
      expect(hubSubscribeSpy).toHaveBeenCalledTimes(2) // initial + one re-open
    })
  })

  it('postTheme pushes the current theme to the live iframe as a theme:update', () => {
    h.bridge.postTheme()
    expect(h.win.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ __nexow: true, type: 'theme:update', theme: widgetTheme(false) }),
      '*'
    )
  })

  describe('capture (Download image)', () => {
    it('posts a capture:request and resolves on the matching capture:result', async () => {
      const p = h.bridge.capture({ pixelRatio: 2, backgroundColor: '#fff' })
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          __nexow: true,
          type: 'capture:request',
          reqId: 1,
          opts: { pixelRatio: 2, backgroundColor: '#fff' }
        }),
        '*'
      )
      h.bridge.onMessage(
        h.evt({ __nexow: true, type: 'capture:result', reqId: 1, dataUrl: 'data:image/png;base64,AAA', width: 100, height: 50 })
      )
      await expect(p).resolves.toEqual({ dataUrl: 'data:image/png;base64,AAA', width: 100, height: 50 })
    })

    it('rejects when the capture reports an error', async () => {
      const p = h.bridge.capture({ pixelRatio: 1 })
      h.bridge.onMessage(h.evt({ __nexow: true, type: 'capture:result', reqId: 1, error: 'tainted canvas' }))
      await expect(p).rejects.toThrow('tainted canvas')
    })

    it('rejects an in-flight capture when the bridge is disposed', async () => {
      const p = h.bridge.capture({ pixelRatio: 1 })
      h.bridge.dispose()
      await expect(p).rejects.toThrow('Widget closed')
    })
  })
})
