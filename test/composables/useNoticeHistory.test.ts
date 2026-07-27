// The toast history behind Account → Notices: entries the notify sink records
// persist to localStorage newest-first with a hard cap, and clear() empties the
// log. The notify plugin binds the key at app boot, so the test works against
// that live binding (the load-from-storage path is usePersistedState's, tested
// there); one lifecycle test on purpose — the binding is app-wide state.

import { describe, expect, it } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, nextTick } from 'vue'
import type { NoticeHistoryEntry } from '~/composables/ui-chrome/useNoticeHistory'

describe('useNoticeHistory', () => {
  it('records newest-first under the cap, persists, and clears', async () => {
    let api!: ReturnType<typeof useNoticeHistory>
    const Probe = defineComponent({
      setup() {
        api = useNoticeHistory()
        return { entries: api.entries }
      },
      template: '<span>{{ entries.length }}</span>'
    })
    const wrapper = await mountSuspended(Probe)

    api.record({ level: 'success', title: 'Badge unlocked', description: 'Silver · Architect' })
    await nextTick()
    expect(wrapper.text()).toBe('1')
    expect(api.entries.value[0]).toMatchObject({
      level: 'success',
      title: 'Badge unlocked',
      description: 'Silver · Architect'
    })
    let saved = JSON.parse(localStorage.getItem('nexow-notice-history') ?? '[]') as NoticeHistoryEntry[]
    expect(saved[0]?.title).toBe('Badge unlocked')

    // Fill to the 200-entry cap: the next record() must evict the oldest.
    const seeded: NoticeHistoryEntry[] = Array.from({ length: 200 }, (_, i) => ({
      id: `seed-${i}`,
      at: 1_000_000 - i,
      level: 'info',
      title: `seed ${i}`
    }))
    api.entries.value = seeded
    api.record({ level: 'error', title: 'Save failed' })
    await nextTick()
    expect(api.entries.value).toHaveLength(200)
    expect(api.entries.value[0]?.title).toBe('Save failed')
    expect(api.entries.value.at(-1)?.id).toBe('seed-198')
    saved = JSON.parse(localStorage.getItem('nexow-notice-history') ?? '[]') as NoticeHistoryEntry[]
    expect(saved).toHaveLength(200)
    expect(saved[0]?.title).toBe('Save failed')

    api.clear()
    await nextTick()
    expect(api.entries.value).toEqual([])
    expect(localStorage.getItem('nexow-notice-history')).toBe('[]')
  })
})
