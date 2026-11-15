// The DAO's People section: who voted today, a podium for the three biggest voices,
// everyone else ranked with their streaks and badges, your own row marked — and, before
// anyone has joined, an invitation instead of an empty table.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { computed } from 'vue'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import People from '~/components/community/dao/People.vue'
import { __resetDaoPeopleForTests } from '~/composables/dao/useDaoPeople'
import type { DaoPerson } from '~/dao/types'

const ME = '00000000-0000-4000-8000-000000000001'
mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: computed(() => true),
  userId: computed(() => ME)
}))

enableAutoUnmount(afterEach)
afterEach(() => __resetDaoPeopleForTests())

const person = (i: number, over: Partial<DaoPerson> = {}): DaoPerson => ({
  userId: `u${i}`, username: `member${i}`, displayName: null, avatarUrl: null, wallet: `W${i}`,
  level: 'gold', weight: 20 - i, isCouncil: false, votes: 10, streak: 0, lastVotedAt: null,
  linkedAt: '2026-11-01T00:00:00Z', badges: [], ...over
})

let board: DaoPerson[] = []
registerEndpoint('/api/dao/people', () => ({
  leaderboard: board,
  activeToday: board.slice(0, 2),
  activeTodayCount: board.length ? 7 : 0,
  members: board.length
}))

async function mount() {
  const wrapper = await mountSuspended(People)
  await flushPromises()
  await new Promise(r => setTimeout(r, 0))
  await flushPromises()
  return wrapper
}

describe('the DAO people section', () => {
  it('puts the top three on a podium and ranks everyone else, your row marked', async () => {
    board = [
      person(1, { displayName: 'Ada Lovelace', badges: ['founder', 'top3'] }),
      person(2),
      person(3),
      person(4, { streak: 5, badges: ['streak3'] }),
      person(5, { userId: ME })
    ]
    const wrapper = await mount()

    const podium = await vi.waitFor(() => {
      const p = wrapper.find('[data-testid="dao-podium"]')
      expect(p.exists()).toBe(true)
      return p
    })
    // Read left to right: second, first, third.
    expect(podium.findAll('.dao-podium').map(x => x.find('p').text())).toEqual(['@member2', 'Ada Lovelace', '@member3'])

    const rows = wrapper.findAll('[data-testid="dao-leaderboard"] li')
    expect(rows.map(r => r.find('span').text())).toEqual(['4', '5'])
    // A streak shows as a flame with its length.
    expect(rows[0]!.text()).toContain('5')
    expect(rows[1]!.text()).toContain('You')
    expect(rows[1]!.classes()).toContain('dao-row--me')
  })

  it('says how many voted today', async () => {
    board = [person(1), person(2), person(3)]
    const wrapper = await mount()

    await vi.waitFor(() => expect(wrapper.find('[data-testid="dao-active-today"]').text()).toContain('7 members voted today'))
  })

  it('invites the first members instead of showing an empty board', async () => {
    board = []
    const wrapper = await mount()

    await vi.waitFor(() => expect(wrapper.text()).toContain('No members yet'))
    const cta = wrapper.findAll('button').find(b => b.text().includes('Be the first to join'))
    expect(cta).toBeDefined()
    await cta!.trigger('click')
    expect(wrapper.emitted('join')).toHaveLength(1)
  })
})
