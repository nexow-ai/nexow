// The broker-action consent gate (#6): a widget's ctx.data.order()/closePosition()
// must NOT reach the provider until the user confirms in the host modal, and a
// decline must surface as an error to the widget instead of trading.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const { placeOrderSpy, closePositionSpy } = vi.hoisted(() => ({
  placeOrderSpy: vi.fn(async () => ({ status: 'filled', orderId: 'o1' })),
  closePositionSpy: vi.fn(async () => ({ status: 'closed' }))
}))

// A fake single-venue registry so the bridge resolves a provider we control instead
// of a real broker (no $fetch / proxy).
vi.mock('~/connections', () => ({
  PROVIDERS: {
    fake: {
      id: 'fake',
      name: 'Fake',
      requiresKey: false,
      fetchHistory: vi.fn(async () => []),
      subscribe: vi.fn(() => () => {}),
      placeOrder: placeOrderSpy,
      closePosition: closePositionSpy
    }
  },
  defaultProviderFor: () => 'fake'
}))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    connections: { value: {} },
    ensureLoaded: async () => {},
    runtimeConnFor: () => ({ providerId: 'fake' })
  })
}))

vi.mock('~/connections/dataHub', () => ({
  hubSubscribe: () => () => {},
  hubHistory: vi.fn(async () => [])
}))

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

import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { widgetTheme } from '~/widgets/theme'

// Built WITHOUT a host component on purpose. This file replaces `~/connections`
// with a single fake venue, and mounting anything real would drag in components
// that expect the whole registry. The bridge stays constructible outside a setup
// (its translator falls back to the app-level one) precisely so a test can isolate
// it like this.
function makeBridge() {
  const win = { postMessage: vi.fn() }
  const iframe = { contentWindow: win, getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLIFrameElement
  const bridge = useWidgetBridge({
    iframe: () => iframe,
    widgetId: () => 'w1',
    files: () => [{ path: 'index.js', code: 'CODE' }],
    theme: () => widgetTheme(false),
    onContextMenu: vi.fn(),
    onFocus: vi.fn(),
    onShortcutKey: vi.fn(),
    onLog: vi.fn(),
    onEmbed: vi.fn()
  })
  const evt = (data: unknown) => ({ source: win, data }) as unknown as MessageEvent
  return { bridge, win, evt }
}

const orderMsg = {
  __nexow: true,
  type: 'data:request',
  reqId: 7,
  method: 'order',
  params: { provider: 'fake', symbol: 'BTCUSD', units: 2, type: 'market' }
}

describe('useWidgetBridge — order consent gate (#6)', () => {
  const confirm = useOrderConfirm()

  beforeEach(() => {
    placeOrderSpy.mockClear()
    closePositionSpy.mockClear()
    // Drain any leftover pending confirmation from a previous test.
    while (confirm.hasPending.value) confirm.resolveCurrent(false)
  })

  it('does not place the order until the user confirms, then executes it', async () => {
    const h = makeBridge()
    h.bridge.onMessage(h.evt(orderMsg))

    // A confirmation is queued and NOTHING has been sent to the provider yet.
    await vi.waitFor(() => expect(confirm.hasPending.value).toBe(true))
    expect(placeOrderSpy).not.toHaveBeenCalled()
    expect(confirm.current.value).toMatchObject({ kind: 'order', venue: 'fake', symbol: 'BTCUSD', side: 'buy', units: 2 })

    confirm.resolveCurrent(true)

    await vi.waitFor(() => expect(placeOrderSpy).toHaveBeenCalledTimes(1))
    await vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ __nexow: true, type: 'data:response', reqId: 7, result: { status: 'filled', orderId: 'o1' } }),
        '*'
      )
    )
  })

  it('never touches the provider when the user declines, and errors back to the widget', async () => {
    const h = makeBridge()
    h.bridge.onMessage(h.evt(orderMsg))

    await vi.waitFor(() => expect(confirm.hasPending.value).toBe(true))
    confirm.resolveCurrent(false)

    await vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ __nexow: true, type: 'data:response', reqId: 7, error: expect.stringContaining('not confirmed') }),
        '*'
      )
    )
    expect(placeOrderSpy).not.toHaveBeenCalled()
  })
})
