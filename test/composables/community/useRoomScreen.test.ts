// @vitest-environment happy-dom
//
// useRoomScreen — watching a room's pinned screen (0212): the snapshot becomes widgets with
// the versions they run; notices on room-screen:<roomId> trigger a jittered, coalesced
// refetch of just the docs that changed (a layout notice reloads the snapshot); a room with
// no screen says so.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { spectatorWidgets, useRoomScreen } from '~/composables/community/useRoomScreen'
import { widgetChildId } from '~/sync/docTypes'

const rt = vi.hoisted(() => ({
  rpc: vi.fn(),
  handler: null as null | ((p: { payload: Record<string, unknown> }) => void),
  topics: [] as { name: string, opts: unknown }[]
}))
mockNuxtImport('useSupabaseClient', () => () => ({
  rpc: rt.rpc,
  channel: (name: string, opts: unknown) => {
    rt.topics.push({ name, opts })
    const ch = {
      on: (_t: string, _f: unknown, fn: (p: { payload: Record<string, unknown> }) => void) => { rt.handler = fn; return ch },
      subscribe: () => ch,
      unsubscribe: async () => 'ok'
    }
    return ch
  }
}))

const layout = { id: 'd1', name: 'Trading', widgets: [{ id: 'w1', fx: 0, fy: 0, fw: 0.5, fh: 0.5, title: 'BTC' }, { id: 'w2', fx: 0.5, fy: 0, fw: 0.5, fh: 0.5, title: 'News', hidden: true }] }
const docs = [
  { collection: 'widget', docId: 'w1', data: { widgetId: 'w1', activeVersionId: 'v1' } },
  { collection: 'widget-version', docId: widgetChildId('w1', 'v1'), data: { widgetId: 'w1', version: { id: 'v1', prompt: '', code: 'render()' } } }
]

let screen: ReturnType<typeof useRoomScreen>
function mountScreen(roomId: string | null = 'r1') {
  mount(defineComponent({ setup() { screen = useRoomScreen(ref(roomId)); return () => null } }))
}

beforeEach(() => {
  rt.rpc.mockReset()
  rt.handler = null
  rt.topics = []
})

describe('spectatorWidgets', () => {
  it('pairs each visible placement with the version it runs', () => {
    const map = new Map(docs.map((d) => [`${d.collection}|${d.docId}`, d.data]))
    const widgets = spectatorWidgets(layout as never, map)
    expect(widgets).toHaveLength(1)
    expect(widgets[0]!.placement.title).toBe('BTC')
    expect(widgets[0]!.version?.code).toBe('render()')
  })
})

describe('useRoomScreen', () => {
  it('loads the snapshot and listens privately for notices', async () => {
    rt.rpc.mockResolvedValueOnce({ data: { title: 'Trading screen', layout, docs }, error: null })
    mountScreen()
    await vi.waitFor(() => expect(screen.widgets.value).toHaveLength(1))
    expect(screen.title.value).toBe('Trading screen')
    expect(rt.topics).toEqual([{ name: 'room-screen:r1', opts: { config: { private: true } } }])
  })

  it('refetches only the changed docs, once per burst, after a jitter', async () => {
    vi.useFakeTimers()
    try {
      rt.rpc.mockResolvedValueOnce({ data: { title: 'T', layout, docs }, error: null })
      mountScreen()
      await vi.advanceTimersByTimeAsync(0)
      rt.rpc.mockResolvedValue({ data: [{ collection: 'widget', docId: 'w1', data: { widgetId: 'w1', activeVersionId: 'v2' } }], error: null })
      rt.handler!({ payload: { kind: 'doc', collection: 'widget', docId: 'w1' } })
      rt.handler!({ payload: { kind: 'doc', collection: 'widget', docId: 'w1' } })
      await vi.advanceTimersByTimeAsync(2100)
      const docCalls = rt.rpc.mock.calls.filter(([fn]) => fn === 'room_screen_docs')
      expect(docCalls).toHaveLength(1)
      expect(docCalls[0]![1]).toEqual({ p_room: 'r1', p_keys: [{ collection: 'widget', docId: 'w1' }] })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reloads the whole snapshot when the layout moves', async () => {
    vi.useFakeTimers()
    try {
      rt.rpc.mockResolvedValue({ data: { title: 'T', layout, docs }, error: null })
      mountScreen()
      await vi.advanceTimersByTimeAsync(0)
      rt.handler!({ payload: { kind: 'layout', rev: 3 } })
      await vi.advanceTimersByTimeAsync(2100)
      expect(rt.rpc.mock.calls.filter(([fn]) => fn === 'room_screen_snapshot')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('says when the room has no screen', async () => {
    rt.rpc.mockResolvedValueOnce({ data: null, error: null })
    mountScreen()
    await vi.waitFor(() => expect(screen.absent.value).toBe(true))
  })
})
