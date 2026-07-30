// Account → Notices, end to end over the durable store: the tab must read the
// account's history back, chart it by kind, and keep the chart and the log agreeing
// when a kind filter is on.

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import NoticesTab from '~/components/account/NoticesTab.vue'
import { clearNoticeEvents, getNoticeEvents, putNoticeEvents, type NoticeEvent } from '~/account/noticeDb'
import { __resetNoticeHistory } from '~/composables/ui-chrome/useNoticeHistory'

const DAY_MS = 86_400_000

function notice(over: Partial<NoticeEvent> & { id: string }): NoticeEvent {
  return {
    at: Date.now(),
    level: 'info',
    kind: 'system',
    source: 'app',
    title: `notice ${over.id}`,
    ...over
  }
}

/** Today, yesterday and three days back, across three different kinds. */
function sample(): NoticeEvent[] {
  const now = Date.now()
  return [
    notice({ id: 'a', at: now, kind: 'achievement', level: 'success', title: 'Badge unlocked' }),
    notice({ id: 'b', at: now - 60_000, kind: 'error', level: 'error', title: 'Save failed' }),
    notice({ id: 'c', at: now - DAY_MS, kind: 'tip', title: 'Try groups' }),
    notice({ id: 'd', at: now - 3 * DAY_MS, kind: 'achievement', level: 'success', title: 'Medal earned' })
  ]
}

/** The tab loads its history asynchronously through IndexedDB. */
async function settle() {
  for (let i = 0; i < 30; i++) {
    await getNoticeEvents()
    await nextTick()
  }
}

beforeEach(async () => {
  __resetNoticeHistory()
  await clearNoticeEvents()
})

afterEach(async () => {
  __resetNoticeHistory()
  await clearNoticeEvents()
})

describe('NoticesTab', () => {
  it('shows the empty state when the account has no history', async () => {
    const wrapper = await mountSuspended(NoticesTab)
    await settle()
    expect(wrapper.text()).toContain('No notices yet')
    expect(wrapper.findAll('.notice-seg')).toHaveLength(0)
  })

  it('plots one column per day of the default 30-day range, stacked by kind', async () => {
    await putNoticeEvents(sample())
    const wrapper = await mountSuspended(NoticesTab)
    await settle()

    // 30 columns; only the three days that carry notices draw segments.
    expect(wrapper.findAll('.flex.h-16 button')).toHaveLength(30)
    expect(wrapper.findAll('.notice-zero')).toHaveLength(27)
    // Today stacks two kinds (achievement + error); the other two days one each.
    expect(wrapper.findAll('.notice-seg')).toHaveLength(4)
    expect(wrapper.findAll('.notice-seg.k-achievement')).toHaveLength(2)
    expect(wrapper.findAll('.notice-seg.k-error')).toHaveLength(1)
    expect(wrapper.findAll('.notice-seg.k-tip')).toHaveLength(1)
  })

  it('counts the headline tiles over the whole history', async () => {
    await putNoticeEvents(sample())
    const wrapper = await mountSuspended(NoticesTab)
    await settle()

    const tiles = wrapper.findAll('dl > div')
    expect(tiles).toHaveLength(4)
    expect(tiles[0]!.text()).toContain('4') // all
    expect(tiles[1]!.text()).toContain('2') // achievements
    expect(tiles[2]!.text()).toContain('1') // alerts + errors
    expect(tiles[3]!.text()).toContain('1') // tips + offers
  })

  it('scopes the chart and the log together when a kind chip is toggled', async () => {
    await putNoticeEvents(sample())
    const wrapper = await mountSuspended(NoticesTab)
    await settle()

    expect(wrapper.findAll('ul > li')).toHaveLength(4)

    // The chips are the legend AND the filter — the first one is 'achievement'
    // (KIND_ORDER), which two of the four notices carry.
    const chip = wrapper.findAll('button[aria-pressed]')
      .find((b) => b.text().includes('Achievement'))
    expect(chip).toBeTruthy()
    await chip!.trigger('click')
    await nextTick()

    expect(wrapper.findAll('ul > li')).toHaveLength(2)
    // The chart followed: only achievement segments are left.
    expect(wrapper.findAll('.notice-seg')).toHaveLength(2)
    expect(wrapper.findAll('.notice-seg.k-error')).toHaveLength(0)
  })

  it('swaps the axis for the hovered column readout', async () => {
    await putNoticeEvents(sample())
    const wrapper = await mountSuspended(NoticesTab)
    await settle()

    const columns = wrapper.findAll('.flex.h-16 button')
    // The last column is today: two notices, two kinds.
    await columns.at(-1)!.trigger('mouseenter')
    await nextTick()
    expect(wrapper.text()).toContain('2 notices')
  })
})
