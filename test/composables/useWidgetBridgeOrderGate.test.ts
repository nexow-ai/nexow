// The broker-action consent gate (#6): a widget's ctx.data.order()/closePosition()
// must NOT reach the provider until the user confirms in the host modal, and a
// decline must surface as an error to the widget instead of trading.

import { describe, it, expect, vi, beforeEach } from 'vitest'

const { placeOrderSpy, closePositionSpy, restSendSpy, mcpCallSpy, access } = vi.hoisted(() => ({
  restSendSpy: vi.fn(async () => ({ number: 1 })),
  mcpCallSpy: vi.fn(async () => ({ data: null, text: 'ok', resources: [] })),
  access: { value: 'write' },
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
      closePosition: closePositionSpy,
      restSend: restSendSpy,
      mcpCall: mcpCallSpy,
      mcpTools: vi.fn(async () => [
        { name: 'list_issues', readOnly: true, destructive: false },
        { name: 'create_issue', readOnly: false, destructive: false }
      ])
    }
  },
  defaultProviderFor: () => 'fake'
}))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({
    connections: { value: {} },
    ensureLoaded: async () => {},
    runtimeConnFor: () => ({ providerId: 'fake', meta: { access: access.value } })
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

// The widget's auto-trade consent ("don't ask again") and the trade announcement.
const auto = vi.hoisted(() => ({ on: false, hasAutoTrade: vi.fn(async () => false), announceTrade: vi.fn() }))
auto.hasAutoTrade.mockImplementation(async () => auto.on)
vi.mock('~/widgets/autoTrade', () => ({ hasAutoTrade: auto.hasAutoTrade, announceTrade: auto.announceTrade }))

import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { widgetTheme } from '~/widgets/theme'

// Built WITHOUT a host component on purpose. This file replaces `~/connections`
// with a single fake venue, and mounting anything real would drag in components
// that expect the whole registry. The bridge stays constructible outside a setup
// (its translator falls back to the app-level one) precisely so a test can isolate
// it like this.
function makeBridge(extra: { title?: () => string; reportActivity?: () => boolean } = {}) {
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
    onEmbed: vi.fn(),
    ...extra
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
    auto.on = false
    auto.announceTrade.mockClear()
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

  it('names the asking widget in the request, and announces the trade once it went through', async () => {
    const h = makeBridge({ title: () => 'BTC Desk' })
    h.bridge.onMessage(h.evt(orderMsg))

    await vi.waitFor(() => expect(confirm.hasPending.value).toBe(true))
    expect(confirm.current.value).toMatchObject({ widgetId: 'w1', widgetTitle: 'BTC Desk' })
    confirm.resolveCurrent(true)

    await vi.waitFor(() => expect(auto.announceTrade).toHaveBeenCalledTimes(1))
    expect(auto.announceTrade).toHaveBeenCalledWith(expect.objectContaining({
      widgetId: 'w1', widgetTitle: 'BTC Desk', venue: 'fake', action: 'order', side: 'buy', units: 2, status: 'filled', orderId: 'o1', auto: false, cloud: false
    }))
  })

  it('a declined order is not announced', async () => {
    const h = makeBridge()
    h.bridge.onMessage(h.evt(orderMsg))
    await vi.waitFor(() => expect(confirm.hasPending.value).toBe(true))
    confirm.resolveCurrent(false)
    await vi.waitFor(() => expect(h.win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ reqId: 7, error: expect.any(String) }), '*'))
    expect(auto.announceTrade).not.toHaveBeenCalled()
  })

  it('with the widget\'s auto-trade consent the order goes straight through — and is still announced', async () => {
    auto.on = true
    const h = makeBridge()
    h.bridge.onMessage(h.evt(orderMsg))

    await vi.waitFor(() => expect(placeOrderSpy).toHaveBeenCalledTimes(1))
    expect(confirm.hasPending.value).toBe(false)
    expect(auto.announceTrade).toHaveBeenCalledWith(expect.objectContaining({ widgetId: 'w1', auto: true }))
  })

  it('EXPLOIT: a thumbnail or preview render (stats off) always asks, consent or not', async () => {
    auto.on = true
    const h = makeBridge({ reportActivity: () => false })
    h.bridge.onMessage(h.evt(orderMsg))

    await vi.waitFor(() => expect(confirm.hasPending.value).toBe(true))
    expect(placeOrderSpy).not.toHaveBeenCalled()
  })
})

// GitHub: a widget changing something on the user's account asks every time.
describe('useWidgetBridge — connector change gate', () => {
  const confirm = useOrderConfirm()
  const call = (method: string, params: Record<string, unknown>) => {
    const h = makeBridge({ title: () => 'Triage' })
    h.bridge.onMessage(h.evt({ __nexow: true, type: 'data:request', reqId: 9, method, params: { provider: 'fake', ...params } }))
    return (match: Record<string, unknown>) => vi.waitFor(() =>
      expect(h.win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'data:response', reqId: 9, ...match }), '*'))
  }
  const send = { method: 'POST', path: '/repos/o/r/issues', params: { a: 1 }, body: { title: 'x' } }

  beforeEach(() => {
    restSendSpy.mockClear()
    mcpCallSpy.mockClear()
    access.value = 'write'
    auto.on = false
    while (confirm.hasPending.value) confirm.resolveCurrent(false)
  })

  it('shows the exact request, and sends it only after a yes', async () => {
    const answered = call('venueSend', send)
    await vi.waitFor(() => expect(confirm.hasPending.value).toBe(true))
    expect(restSendSpy).not.toHaveBeenCalled()
    expect(confirm.current.value).toMatchObject({
      kind: 'connectorWrite', venue: 'Fake', widgetTitle: 'Triage', action: 'POST /repos/o/r/issues?a=1', content: JSON.stringify({ title: 'x' }, null, 2), danger: false
    })
    confirm.resolveCurrent(true)
    await answered({ result: { number: 1 } })
  })

  it('a no sends nothing, and the auto-trade consent does not skip the question', async () => {
    auto.on = true
    const answered = call('mcpCall', { tool: 'create_issue', args: { title: 'x' } })
    await vi.waitFor(() => expect(confirm.hasPending.value).toBe(true))
    confirm.resolveCurrent(false)
    await answered({ error: expect.stringContaining('not confirmed') })
    expect(mcpCallSpy).not.toHaveBeenCalled()
  })

  it('a read-only tool runs at once, and is sent as a read', async () => {
    await call('mcpCall', { tool: 'list_issues' })({ result: { data: null, text: 'ok', resources: [] } })
    expect(confirm.hasPending.value).toBe(false)
    expect(mcpCallSpy).toHaveBeenCalledWith(expect.objectContaining({ tool: 'list_issues' }), expect.anything(), { write: false })
  })

  it('a read-only connection and an unknown tool are refused without asking', async () => {
    await call('mcpCall', { tool: 'nope' })({ error: expect.stringContaining('no tool "nope"') })
    access.value = 'read'
    await call('venueSend', send)({ error: expect.stringContaining('read-only') })
    await call('mcpCall', { tool: 'create_issue' })({ error: expect.stringContaining('read-only') })
    expect(confirm.hasPending.value).toBe(false)
    expect(restSendSpy).not.toHaveBeenCalled()
    expect(mcpCallSpy).not.toHaveBeenCalled()
  })
})
