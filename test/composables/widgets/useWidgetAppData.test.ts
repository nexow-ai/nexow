// The Data tab's live half. widget_app_rows is not in the realtime publication, so the
// tab listens on the host's reserved private channel, and `live` must only ever say what
// the socket really managed: a tab that subscribed to a table nobody publishes used to
// say "live" while receiving nothing.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'

const rows = vi.hoisted(() => ({ range: vi.fn(async () => ({ data: [], error: null, count: 0 })) }))
const chain: Record<string, unknown> = {}
for (const m of ['select', 'eq', 'contains', 'order']) chain[m] = () => chain
chain.range = rows.range
const client = { from: vi.fn(() => chain), channel: vi.fn(), removeChannel: vi.fn() }
mockNuxtImport('useSupabaseClient', () => () => client)

type Consumer = { onEvent: () => void; onJoined?: (joined: boolean) => void }
const channels = vi.hoisted(() => ({
  acquired: [] as { deploymentId: string; channel: string; consumer: Consumer }[],
  release: vi.fn()
}))
vi.mock('~/composables/widgets/useWidgetAppChannels', () => ({
  useWidgetAppChannels: () => ({
    acquire: (deploymentId: string, channel: string, consumer: Consumer) => {
      channels.acquired.push({ deploymentId, channel, consumer })
      return { release: channels.release }
    }
  })
}))

import { useWidgetAppData } from '~/composables/widgets/useWidgetAppData'

beforeEach(() => {
  vi.useFakeTimers()
  channels.acquired.length = 0
  channels.release.mockClear()
  rows.range.mockClear()
  client.channel.mockClear()
})
afterEach(() => vi.useRealTimers())

function make() {
  const data = useWidgetAppData(() => 'dep-1', () => null, () => 'lin-1')
  data.start()
  return data
}

describe('useWidgetAppData live', () => {
  it('joins the reserved channel through the shared registry, not a table subscription', () => {
    make()
    expect(channels.acquired.map((a) => [a.deploymentId, a.channel])).toEqual([['dep-1', '_rows']])
    expect(client.channel).not.toHaveBeenCalled()
  })

  it('is live only once the socket joined, and not after RLS refuses it', () => {
    const data = make()
    expect(data.live.value).toBe(false)
    channels.acquired[0]!.consumer.onJoined!(true)
    expect(data.live.value).toBe(true)
    channels.acquired[0]!.consumer.onJoined!(false)
    expect(data.live.value).toBe(false)
  })

  it('a burst of pings re-reads once, and once more for the tail of the burst', async () => {
    const data = make()
    await data.query({ collection: 'quotes' })
    rows.range.mockClear()
    const ping = channels.acquired[0]!.consumer.onEvent
    ping()
    ping()
    await vi.advanceTimersByTimeAsync(150)
    ping()
    expect(rows.range).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(100)
    expect(rows.range).toHaveBeenCalledTimes(1)
    expect(data.liveRev.value).toBe(1)
    await vi.advanceTimersByTimeAsync(1200)
    expect(rows.range).toHaveBeenCalledTimes(2)
    expect(data.liveRev.value).toBe(2)
  })

  it('stop releases the channel and cancels pending re-reads', async () => {
    const data = make()
    await data.query({ collection: 'quotes' })
    rows.range.mockClear()
    channels.acquired[0]!.consumer.onJoined!(true)
    channels.acquired[0]!.consumer.onEvent()
    data.stop()
    expect(channels.release).toHaveBeenCalledTimes(1)
    expect(data.live.value).toBe(false)
    await vi.advanceTimersByTimeAsync(2000)
    expect(rows.range).not.toHaveBeenCalled()
  })
})

describe('useWidgetAppData reads', () => {
  // supabase-js answers most failures as `{ error }`, but a dropped connection can throw:
  // that used to leave a blank table with no message and `loading` cleared silently.
  it('a read that throws reports the error instead of a silent empty table', async () => {
    rows.range.mockImplementationOnce(async () => { throw new TypeError('Failed to fetch') })
    const data = useWidgetAppData(() => 'dep-1', () => null, () => 'lin-1')
    await data.query({ collection: 'quotes' })
    expect(data.error.value).toBe('Failed to fetch')
    expect(data.loading.value).toBe(false)

    await data.query({ collection: 'quotes' })
    expect(data.error.value).toBeNull()
  })
})

