// Whose lineage may a widget write under, with the viewer's credentials?
//
// A community preview injects the lineage its post claims, and nothing verifies that claim. So a
// stranger's post could otherwise overwrite a viewer's ctx.usage row for any published widget,
// just by being scrolled past. Only a host that read the lineage from the viewer's OWN docs (an
// installed widget) may have its injected value trusted here.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

// These handler fixtures do not open a private widget data session.
vi.mock('~/composables/widgets/useDesktopWidgetPersistence', () => ({
  useDesktopWidgetPersistence: () => ({ resolve: async () => null, dispose() {} }),
  canUseWidgetJournalOffline: () => false
}))

vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ connections: { value: {} }, ensureLoaded: async () => {}, runtimeConnFor: () => null })
}))
vi.mock('~/composables/widgets/useWidgetConnections', () => ({
  useWidgetConnections: () => ({ record: vi.fn(), clear: vi.fn() })
}))
vi.mock('~/composables/widgets/useWidgetDataCalls', () => ({
  useWidgetDataCalls: () => ({ record: vi.fn(), list: () => [], clear: vi.fn() })
}))
vi.mock('~/connections/dataHub', () => ({ hubSubscribe: () => () => {}, hubHistory: vi.fn(async () => []) }))
vi.mock('~/composables/links/useWidgetBus', () => ({
  useWidgetBus: () => ({
    registerBridge: vi.fn(() => vi.fn()),
    unregisterBridge: vi.fn(),
    registerLink: vi.fn(),
    unregisterLink: vi.fn(),
    publish: vi.fn(),
    emitFromLink: vi.fn()
  })
}))

const { records, rpc } = vi.hoisted(() => ({
  records: new Map<string, Record<string, unknown> | null>(),
  rpc: vi.fn()
}))
vi.mock('~/widgets/db', () => ({
  getWidgetState: vi.fn(async () => ({})),
  setWidgetState: vi.fn(async () => {}),
  getWidgetRecord: vi.fn(async (id: string) => records.get(id) ?? null)
}))
mockNuxtImport('useSupabaseClient', () => () => ({ rpc, from: vi.fn() }))

import { useWidgetBridge } from '~/composables/widgets/useWidgetBridge'
import { widgetTheme } from '~/widgets/theme'

const CLAIMED = '6f1c2a40-0000-4000-8000-00000000aaaa'
const OWN = '6f1c2a40-0000-4000-8000-00000000bbbb'

function makeBridge(opts: { widgetId?: string; lineageId?: string; lineageOwned?: boolean } = {}) {
  const win = { postMessage: vi.fn() }
  const iframe = { contentWindow: win, getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLIFrameElement
  const bridge = useWidgetBridge({
    iframe: () => iframe,
    widgetId: () => opts.widgetId ?? 'community:post-1',
    files: () => [{ path: 'index.js', code: 'export function render(){}' }],
    theme: () => widgetTheme(false),
    onContextMenu: vi.fn(),
    onFocus: vi.fn(),
    onShortcutKey: vi.fn(),
    onLog: vi.fn(),
    onEmbed: vi.fn(),
    ...(opts.lineageId ? { lineageId: () => opts.lineageId! } : {}),
    ...(opts.lineageOwned ? { lineageOwned: () => true } : {})
  })
  return async (method: string, params: unknown = { progress: 1 }) => {
    const reqId = Math.floor(Math.random() * 1e9)
    bridge.onMessage({ source: win, data: { __nexow: true, type: 'usage:request', reqId, method, params } } as unknown as MessageEvent)
    await vi.waitFor(() => {
      expect(win.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'usage:response', reqId }), '*')
    })
    const call = win.postMessage.mock.calls.find((c) => (c[0] as { reqId?: number }).reqId === reqId)!
    return (call[0] as { result?: unknown }).result
  }
}

beforeEach(() => {
  records.clear()
  rpc.mockReset().mockResolvedValue({ data: true, error: null })
})

describe('ctx.usage lineage', () => {
  it('a preview cannot write under the lineage its post claims', async () => {
    const usage = makeBridge({ lineageId: CLAIMED })
    expect(await usage('record')).toBe(false)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('a preview cannot read under it either, so it behaves as it always has', async () => {
    const usage = makeBridge({ lineageId: CLAIMED })
    expect(await usage('list')).toEqual([])
    expect(rpc).not.toHaveBeenCalled()
  })

  it('an installed widget writes under the lineage from the viewer\'s own docs', async () => {
    const usage = makeBridge({ widgetId: 'widget-123', lineageId: OWN, lineageOwned: true })
    expect(await usage('record')).toBe(true)
    expect(rpc).toHaveBeenCalledWith('record_widget_usage', { p_lineage_id: OWN, p_data: { progress: 1 } })
  })

  it('a canvas widget still uses its own record, whatever is injected', async () => {
    records.set('widget-123', { lineage: { id: OWN } })
    const usage = makeBridge({ widgetId: 'widget-123', lineageId: CLAIMED })
    await usage('record')
    expect(rpc).toHaveBeenCalledWith('record_widget_usage', expect.objectContaining({ p_lineage_id: OWN }))
  })
})
