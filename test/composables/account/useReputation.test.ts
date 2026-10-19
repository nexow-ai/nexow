// @vitest-environment nuxt
//
// The reputation snapshot loader and — the part that can actually go wrong — the
// badge-unlock announcer sitting on top of it.
//
// Three invariants are written into the source as comments, i.e. they are past
// incidents:
//   1. The FIRST look on a device is a baseline: it must announce nothing, or a
//      fresh device replays the user's whole badge history at them.
//   2. A crossed tier announces EXACTLY once per session even though two
//      surfaces (the You-tab strip and the Account wall) both call load().
//   3. Seen tiers ADVANCE, never replace: a snapshot that reads lower (deleted
//      content, an un-hydrated store, a failed count query) must not erase
//      already-announced tiers, or the next accurate snapshot re-announces them.
// Plus: the notice row has to carry the badge id and tier as DATA (meta), since
// the achievements chart is built from those rows, not from the sentence.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { defineComponent } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { __resetPersistedStateBindingsForTests } from '~/composables/ui-chrome/usePersistedState'
import type { SeenTiers } from '~/utils/reputation'
import { TIER_REWARD_CREDITS } from '~/utils/reputation'

interface NoticeInput {
  level: string
  kind: string
  source: string
  title: string
  description: string
  meta?: Record<string, unknown>
}

const { supa, auth, history } = vi.hoisted(() => ({
  supa: {
    dataByTable: {} as Record<string, Record<string, unknown>[]>,
    countByTable: {} as Record<string, number>,
    failTable: null as string | null
  },
  auth: { userId: { value: null as string | null } },
  history: { record: vi.fn((_input: NoticeInput) => {}) }
}))

/** Awaitable supabase filter chain: .select().eq()/.neq()/.or()/.limit() resolves like supabase-js. */
function chain(table: string) {
  const result = () => (
    supa.failTable === table
      ? Promise.reject(new Error(`query failed: ${table}`))
      : Promise.resolve({
          data: supa.dataByTable[table] ?? [],
          count: supa.countByTable[table] ?? 0,
          error: null
        })
  )
  const links: Record<string, unknown> = {
    eq: () => links,
    neq: () => links,
    or: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = { from: vi.fn((table: string) => ({ select: () => chain(table) })) }

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useSupabaseUser', () => () => ({ value: { created_at: null as string | null } }))
mockNuxtImport('useI18n', () => () => ({ t: (key: string) => key }))
mockNuxtImport('useNoticeHistory', () => () => history)

// The claim poke + the balance refresh it triggers both go through $fetch.
const CLAIM_URL = '/api/reputation/claim-rewards'
const fetchMock = vi.fn(async (_url: string, _opts?: Record<string, unknown>): Promise<unknown> => ({
  granted: [], total: 0, balance: 0, available: 0
}))
vi.stubGlobal('$fetch', fetchMock)

function claimCalls() {
  return fetchMock.mock.calls.filter(([url]) => url === CLAIM_URL)
}

import { useReputation } from '~/composables/account/useReputation'
import { useBadgeModal } from '~/composables/account/useBadgeModal'
import { __resetBadgeRewardsForTests } from '~/composables/account/useBadgeRewards'

const SEEN_KEY = 'nexow-reputation-seen'

let api: ReturnType<typeof useReputation>
let badges: ReturnType<typeof useBadgeModal>

const Harness = defineComponent({
  setup() {
    api = useReputation()
    badges = useBadgeModal()
    return () => null
  }
})

/** Unique per test: the session-level announce dedupe is keyed by user id and
 *  deliberately never resets, so reusing an id would leak across cases. */
let uidCounter = 0
function freshUid(): string {
  uidCounter += 1
  return `uid-${uidCounter}`
}

/** Pretend this device has looked before, with the given already-seen tiers.
 *  An EMPTY map is still a "previous look" — only a missing entry is a baseline. */
function seedSeen(uid: string, seen: SeenTiers) {
  useState<Record<string, SeenTiers>>(SEEN_KEY, () => ({})).value = { [uid]: seen }
}

function seenFor(uid: string): SeenTiers | undefined {
  return useState<Record<string, SeenTiers>>(SEEN_KEY, () => ({})).value[uid]
}

function recordedFor(badge: string): NoticeInput[] {
  return history.record.mock.calls
    .map(([input]) => input)
    .filter((input) => input.meta?.badge === badge)
}

describe('useReputation', () => {
  beforeEach(async () => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    supa.dataByTable = {}
    supa.countByTable = {}
    supa.failTable = null
    auth.userId.value = freshUid()
    history.record.mockClear()
    client.from.mockClear()
    fetchMock.mockClear()
    fetchMock.mockImplementation(async () => ({ granted: [], total: 0, balance: 0, available: 0 }))
    __resetBadgeRewardsForTests()

    useState<Record<string, SeenTiers>>(SEEN_KEY, () => ({})).value = {}
    useState('nexow-badge-modal-queue', () => []).value = []
    useState('nexow-badge-modal-open', () => false).value = false

    await mountSuspended(Harness)
  })

  it('does nothing at all for a signed-out visitor', async () => {
    auth.userId.value = null
    await api.load()

    expect(api.stats.value).toBeNull()
    expect(api.summary.value).toBeNull()
    expect(client.from).not.toHaveBeenCalled()
    expect(api.loading.value).toBe(false)
  })

  it('builds the snapshot from the owner\'s own rows and scores it', async () => {
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, (_, i) => ({
      like_count: i === 0 ? 12 : 0,
      comment_count: i === 0 ? 3 : 0,
      created_at: '2026-07-01T02:00:00Z' // 02:00 UTC → counts as a night post
    }))
    supa.dataByTable.marketplace_assets = [{ install_count: 20 }]
    supa.countByTable.profile_follows = 6
    supa.countByTable.profile_boards = 2

    await api.load()

    const stats = api.stats.value!
    expect(stats.posts).toBe(10)
    expect(stats.likesReceived).toBe(12)
    expect(stats.commentsReceived).toBe(3)
    expect(stats.assetsPublished).toBe(1)
    expect(stats.installsReceived).toBe(20)
    expect(stats.followers).toBe(6)
    expect(stats.nightPosts).toBe(10)

    const summary = api.summary.value!
    expect(summary.points).toBeGreaterThan(0)
    // 10 posts is the silver threshold for storyteller; 12 likes is bronze.
    expect(summary.achievements.find((a) => a.id === 'storyteller')!.tier).toBe(2)
    expect(summary.achievements.find((a) => a.id === 'crowdPleaser')!.tier).toBe(1)
    expect(summary.achievements.find((a) => a.id === 'automator')!.tier).toBe(0)
    expect(api.error.value).toBeNull()
  })

  it('flips loading around the fetch', async () => {
    const pending = api.load()
    expect(api.loading.value).toBe(true)
    await pending
    expect(api.loading.value).toBe(false)
  })

  // Invariant 1.
  it('BASELINES the first look on a device: nothing announced, tiers remembered', async () => {
    const uid = auth.userId.value!
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))

    await api.load()

    expect(history.record).not.toHaveBeenCalled()
    expect(badges.queue.value).toHaveLength(0)
    expect(badges.open.value).toBe(false)
    // …but the tiers ARE banked, so the next look has something to diff against.
    expect(seenFor(uid)).toMatchObject({ storyteller: 2 })
  })

  // Invariant 2 + the notice-as-data rule.
  it('announces a newly crossed tier once, as both a modal and a data-carrying notice', async () => {
    const uid = auth.userId.value!
    seedSeen(uid, { storyteller: 1 })
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))

    await api.load()

    const items = badges.queue.value.filter((item) => item.id === 'storyteller')
    expect(items).toHaveLength(1)
    expect(items[0]!.tier).toBe(2)
    expect(items[0]!.celebrating).toBe(true)
    expect(badges.open.value).toBe(true)

    const notices = recordedFor('storyteller')
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      level: 'success',
      kind: 'achievement',
      source: 'reputation',
      meta: { badge: 'storyteller', tier: 2 }
    })

    // The second surface loading the same snapshot must not announce again.
    const noticesBefore = history.record.mock.calls.length
    const queueBefore = badges.queue.value.length
    await api.load()
    expect(history.record.mock.calls.length).toBe(noticesBefore)
    expect(badges.queue.value.length).toBe(queueBefore)
  })

  it('does not re-announce a tier the device has already banked', async () => {
    const uid = auth.userId.value!
    seedSeen(uid, { storyteller: 2 })
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))

    await api.load()
    expect(recordedFor('storyteller')).toHaveLength(0)
    expect(badges.queue.value).toHaveLength(0)
  })

  it('flags rare and legendary medals distinctly from tiered badges', async () => {
    const uid = auth.userId.value!
    seedSeen(uid, {}) // an empty map is still "looked before", not a baseline
    supa.countByTable.profile_follows = 1000 // luminary (legendary, 1000 followers)
    supa.countByTable.profile_friends = 100 // dynasty (rare, 100 friends)

    await api.load()

    const luminary = recordedFor('luminary')[0]
    expect(luminary?.meta).toMatchObject({ badge: 'luminary', tier: 3, legendary: true })
    expect(luminary?.meta).not.toHaveProperty('rare')

    const dynasty = recordedFor('dynasty')[0]
    expect(dynasty?.meta).toMatchObject({ badge: 'dynasty', tier: 3, rare: true })
    expect(dynasty?.meta).not.toHaveProperty('legendary')

    expect(badges.queue.value.find((i) => i.id === 'luminary')?.legendary).toBe(true)
    expect(badges.queue.value.find((i) => i.id === 'dynasty')?.rare).toBe(true)
    // Medals are stored at the max tier so they never announce twice.
    expect(seenFor(uid)).toMatchObject({ luminary: 3, dynasty: 3 })
  })

  // Invariant 3.
  it('ADVANCES seen tiers — a snapshot that reads lower never erases history', async () => {
    const uid = auth.userId.value!
    seedSeen(uid, {})
    supa.dataByTable.profile_posts = Array.from({ length: 50 }, () => ({ like_count: 0, comment_count: 0 }))

    await api.load()
    expect(seenFor(uid)).toMatchObject({ storyteller: 3 })

    // A transient zero (store not hydrated / count query failed).
    supa.dataByTable.profile_posts = []
    await api.load()

    expect(api.stats.value!.posts).toBe(0)
    expect(seenFor(uid)).toMatchObject({ storyteller: 3 })
  })

  it('keeps each account\'s seen tiers separate', async () => {
    const first = auth.userId.value!
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))
    await api.load()
    expect(seenFor(first)).toMatchObject({ storyteller: 2 })

    const second = freshUid()
    auth.userId.value = second
    await api.load()

    expect(seenFor(first)).toMatchObject({ storyteller: 2 })
    // The other account gets its own baseline, and announces nothing.
    expect(seenFor(second)).toMatchObject({ storyteller: 2 })
    expect(history.record).not.toHaveBeenCalled()
  })

  it('surfaces a failed query as an error and stops loading', async () => {
    supa.failTable = 'profile_posts'
    await api.load()

    expect(api.error.value).toContain('query failed')
    expect(api.loading.value).toBe(false)
    expect(api.stats.value).toBeNull()
    expect(history.record).not.toHaveBeenCalled()
  })

  it('clears a previous error on a successful reload', async () => {
    supa.failTable = 'profile_posts'
    await api.load()
    expect(api.error.value).not.toBeNull()

    supa.failTable = null
    await api.load()
    expect(api.error.value).toBeNull()
    expect(api.stats.value).not.toBeNull()
  })
})

describe('useReputation — badge credit rewards', () => {
  beforeEach(async () => {
    __resetPersistedStateBindingsForTests()
    localStorage.clear()
    supa.dataByTable = {}
    supa.countByTable = {}
    supa.failTable = null
    auth.userId.value = freshUid()
    history.record.mockClear()
    client.from.mockClear()
    fetchMock.mockClear()
    fetchMock.mockImplementation(async () => ({ granted: [], total: 0, balance: 0, available: 0 }))
    __resetBadgeRewardsForTests()
    useState<Record<string, SeenTiers>>(SEEN_KEY, () => ({})).value = {}
    useState('nexow-badge-modal-queue', () => []).value = []
    useState('nexow-badge-modal-open', () => false).value = false
    await mountSuspended(Harness)
  })

  it('asks the server to pay an earned tier the ledger has not, then refreshes the balance', async () => {
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))
    fetchMock.mockImplementation(async (url: string) => url === CLAIM_URL
      ? {
          granted: [
            { id: 'storyteller', tier: 1, credits: TIER_REWARD_CREDITS[0] },
            { id: 'storyteller', tier: 2, credits: TIER_REWARD_CREDITS[1] }
          ],
          total: TIER_REWARD_CREDITS[0] + TIER_REWARD_CREDITS[1],
          balance: 112_500,
          available: 112_500
        }
      : { balance: 112_500, held: 0, available: 112_500, plan_key: 'free' })

    await api.load()
    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1))

    expect(claimCalls()[0]![1]).toMatchObject({ method: 'POST' })
    await vi.waitFor(() => expect(api.rewardsTotal.value).toBe(TIER_REWARD_CREDITS[0] + TIER_REWARD_CREDITS[1]))
    expect(api.rewards.value.get('storyteller:2')).toMatchObject({ id: 'storyteller', tier: 2, credits: TIER_REWARD_CREDITS[1] })
    // The header chip reads the balance route — a grant must re-read it.
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/billing/balance')).toBe(true))
  })

  it('does not bother the server when every earned tier is already paid', async () => {
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))
    supa.dataByTable.badge_rewards = [
      { badge_id: 'storyteller', tier: 1, credits: TIER_REWARD_CREDITS[0], granted_at: '2026-08-01T00:00:00Z' },
      { badge_id: 'storyteller', tier: 2, credits: TIER_REWARD_CREDITS[1], granted_at: '2026-08-02T00:00:00Z' }
    ]

    await api.load()
    await vi.waitFor(() => expect(api.rewardsTotal.value).toBe(TIER_REWARD_CREDITS[0] + TIER_REWARD_CREDITS[1]))

    expect(claimCalls()).toHaveLength(0)
  })

  it('rests a tier the server declined instead of asking again on every load', async () => {
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))

    await api.load()
    await vi.waitFor(() => expect(claimCalls()).toHaveLength(1))
    await api.load()
    await api.load()

    // Still one: the server said nothing was verified, and nothing changed since.
    expect(claimCalls()).toHaveLength(1)
    expect(api.rewardsTotal.value).toBe(0)
  })

  it('never claims for a signed-out visitor or when the ledger cannot be read', async () => {
    auth.userId.value = null
    await api.load()
    expect(claimCalls()).toHaveLength(0)

    auth.userId.value = freshUid()
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))
    supa.failTable = 'badge_rewards'
    await api.load()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(claimCalls()).toHaveLength(0)
  })

  it('the celebration carries the credits the unlock pays', async () => {
    const uid = auth.userId.value!
    seedSeen(uid, { storyteller: 1 })
    supa.dataByTable.profile_posts = Array.from({ length: 10 }, () => ({ like_count: 0, comment_count: 0 }))

    await api.load()

    const item = badges.queue.value.find((entry) => entry.id === 'storyteller')
    expect(item?.credits).toBe(TIER_REWARD_CREDITS[1]) // silver only — bronze was already seen
  })
})
