// The account's platform-notice history behind Account → Notices. What matters here
// is the composable's contract over the durable store: record() lands optimistically
// AND persists, load() reads what a previous session wrote, and the legacy
// device-local log is drained exactly once — dropping its localStorage key only after
// the rows are verifiably in the store, because that key was the only copy.

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'
import { clearNoticeEvents, getNoticeEvents, putNoticeEvents, type NoticeEvent } from '~/account/noticeDb'
import { __resetNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'

const LEGACY_KEY = 'nexow-notice-history'

/** Mount a probe that exposes the singleton to the test. */
async function mountProbe() {
  let api!: ReturnType<typeof useNoticeHistory>
  const Probe = defineComponent({
    setup() {
      api = useNoticeHistory()
      return { entries: api.entries }
    },
    template: '<span>{{ entries.length }}</span>'
  })
  const wrapper = await mountSuspended(Probe)
  return { api, wrapper }
}

/** record() is fire-and-forget and the write goes through IndexedDB, so a fixed
 *  number of ticks is not enough — wait for the store to actually settle. */
async function settle(until?: () => boolean) {
  for (let i = 0; i < 50; i++) {
    await getNoticeEvents()
    await nextTick()
    if (!until || until()) return
  }
}

beforeEach(async () => {
  localStorage.removeItem(LEGACY_KEY)
  __resetNoticeHistory()
  await clearNoticeEvents()
})

afterEach(async () => {
  localStorage.removeItem(LEGACY_KEY)
  __resetNoticeHistory()
  await clearNoticeEvents()
})

describe('useNoticeHistory', () => {
  it('records newest-first, persists to the store, and clears', async () => {
    const { api, wrapper } = await mountProbe()
    await api.load()

    api.record({
      level: 'success',
      kind: 'achievement',
      source: 'reputation',
      title: 'Badge unlocked',
      description: 'Silver · Architect'
    })
    await settle(() => api.entries.value.length === 1)

    expect(wrapper.text()).toBe('1')
    expect(api.entries.value[0]).toMatchObject({
      level: 'success',
      kind: 'achievement',
      source: 'reputation',
      title: 'Badge unlocked',
      description: 'Silver · Architect'
    })
    // The point of the rewrite: it is in the DURABLE store, not just in memory.
    expect((await getNoticeEvents())[0]?.title).toBe('Badge unlocked')

    api.record({ level: 'error', kind: 'error', source: 'app', title: 'Save failed' })
    await settle(() => api.entries.value.length === 2)
    expect(api.entries.value.map((e) => e.title)).toEqual(['Save failed', 'Badge unlocked'])

    await api.clear()
    expect(api.entries.value).toEqual([])
    expect(await getNoticeEvents()).toEqual([])
  })

  it('load() reads back what a previous session persisted', async () => {
    await putNoticeEvents([
      { id: 'p-1', at: 1_700_000_000_000, level: 'info', kind: 'tip', source: 'tips', title: 'Try groups' }
    ])
    const { api } = await mountProbe()
    await api.load()
    await settle()

    expect(api.entries.value.map((e) => e.id)).toEqual(['p-1'])
    expect(api.loaded.value).toBe(true)
  })

  it('drains the legacy device-local log once, inferring kinds from the old level', async () => {
    localStorage.setItem(LEGACY_KEY, JSON.stringify([
      { id: 'old-1', at: 1_700_000_002_000, level: 'error', title: 'Save failed' },
      { id: 'old-2', at: 1_700_000_001_000, level: 'warn', title: 'Nearly out of space' },
      { id: 'old-3', at: 1_700_000_000_000, level: 'success', title: 'Badge unlocked', description: 'Bronze' }
    ]))

    const { api } = await mountProbe()
    await api.load()
    await settle()

    const stored = await getNoticeEvents()
    expect(stored.map((e) => e.id)).toEqual(['old-1', 'old-2', 'old-3'])
    // The old log only knew the level; the kind is inferred the same way an
    // untagged notify() call is, so nothing lands as an unknown kind.
    expect(stored.map((e) => e.kind)).toEqual(['error', 'alert', 'system'])
    expect(stored[2]?.description).toBe('Bronze')
    // Timestamps are preserved — the history keeps its dates, it is not re-stamped.
    expect(stored[0]?.at).toBe(1_700_000_002_000)
    // Drained: the key is gone, so the next boot cannot double-import.
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('ignores a corrupt legacy log instead of failing the load', async () => {
    localStorage.setItem(LEGACY_KEY, '{not json')
    const { api } = await mountProbe()
    await api.load()
    await settle()

    expect(api.loaded.value).toBe(true)
    expect(await getNoticeEvents()).toEqual([])
  })

  it('skips legacy rows missing the fields every consumer reads', async () => {
    localStorage.setItem(LEGACY_KEY, JSON.stringify([
      { id: 'ok', at: 1_700_000_000_000, level: 'info', title: 'Kept' },
      { id: 'no-title', at: 1_700_000_000_001, level: 'info' },
      { id: 'no-time', level: 'info', title: 'Dropped' }
    ]))

    const { api } = await mountProbe()
    await api.load()
    await settle()

    const stored: NoticeEvent[] = await getNoticeEvents()
    expect(stored.map((e) => e.id)).toEqual(['ok'])
  })
})
