// The DAO's participation path, signed in: the one-button join card (and its member
// strip once joined), the one-tap vote on a ballot card, "you voted" after it, and the
// empty ballot offering the four kinds of proposal to start from.
//
// The wallet itself is out of scope here (phantomLink / useSolanaWallet own it): a
// stand-in Phantom provider makes this browser "have" the extension, and the vote
// function is replaced so a card's tap can be observed without a chain.

import { describe, it, expect, afterEach, vi } from 'vitest'
import { computed } from 'vue'
import { mockNuxtImport, mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import DaoTab from '~/components/community/DaoTab.vue'
import { __resetDaoForTests } from '~/composables/dao/useDao'

const { castDaoVote } = vi.hoisted(() => ({ castDaoVote: vi.fn(async () => 'sent' as const) }))
vi.mock('~/composables/dao/useDaoProposal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/composables/dao/useDaoProposal')>()),
  castDaoVote
}))

mockNuxtImport('useAuth', () => () => ({
  isAuthenticated: computed(() => true),
  userId: computed(() => '00000000-0000-4000-8000-000000000001')
}))

// This browser "has" Phantom: the extension's provider, injected before anything asks.
;(globalThis as unknown as { phantom: unknown }).phantom = {
  solana: { isPhantom: true, isConnected: false, publicKey: null, on() {}, off() {}, removeListener() {}, connect: vi.fn(), disconnect: vi.fn() }
}

enableAutoUnmount(afterEach)
afterEach(() => {
  __resetDaoForTests()
  castDaoVote.mockClear()
})

const now = Date.now()
const iso = (ms: number) => new Date(now + ms).toISOString()

let linked = false
let proposals: unknown[] = []

const ballot = (over: Record<string, unknown>) => ({
  id: 'p1', kind: 'roadmap', governance: 'treasury', authorId: null, authorUsername: 'ada', authorWallet: 'x',
  title: 'Open-source the widget runtime', body: '', payload: { kind: 'roadmap', area: 'widgets' }, payloadHash: 'a'.repeat(64),
  descriptionLink: '', onchainPubkey: 'x', state: 'voting', tamperedReason: null, yesWeight: 30, noWeight: 10, vetoWeight: 0,
  voterCount: 9, votingAt: iso(-30_000), votingEndsAt: iso(150_000), cooloffEndsAt: iso(270_000), txSignatures: {}, postId: null,
  createdAt: iso(-60_000), myChoice: null, ...over
})

registerEndpoint('/api/dao/config', () => ({
  enabled: true, cluster: 'devnet', programId: 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw',
  realm: '', communityMint: '', councilMint: '', usdcMint: '', treasuryGovernance: '', bountyGovernance: '',
  treasury: { native: '', usdc: '' }, escrow: { native: '', usdc: '' }, feePayer: '', councilWallets: [],
  proposeMinWeight: 3, votingTime: 180, cooloffTime: 120
}))
registerEndpoint('/api/dao/overview', () => ({
  treasury: { sol: 50_000_000, usdcUnits: '1000000000' }, escrow: { sol: 0, usdcUnits: '0' },
  pool: { balance: 98000, reserved: 0 }, members: 42, totalWeight: 120, feeBps: 0, activeProposals: 1, activity: []
}))
registerEndpoint('/api/dao/me', () => ({
  linked, wallet: linked ? 'FzU1FkP7phbZstnhWM1ZiErzpGAysB24QRT9vxom37RE' : null, isCouncil: false,
  mintedWeight: linked ? 3 : 0, targetWeight: 3, level: 'gold', points: 1840, reason: 'ok', eligibleAt: null,
  canPropose: linked, lastSyncedAt: null, syncError: null, activeProposalId: null
}))
registerEndpoint('/api/dao/proposals', () => proposals)
const day = (i: number) => new Date(Date.now() - (13 - i) * 86_400_000).toISOString().slice(0, 10)
registerEndpoint('/api/dao/stats', () => ({
  days: Array.from({ length: 14 }, (_, i) => day(i)),
  membersByDay: Array.from({ length: 14 }, (_, i) => ({ day: day(i), members: 30 + i })),
  votesByDay: Array.from({ length: 14 }, (_, i) => ({ day: day(i), votes: i % 3, weight: (i % 3) * 3 })),
  powerByLevel: [
    { level: 'bronze', members: 10, weight: 0 },
    { level: 'silver', members: 20, weight: 20 },
    { level: 'gold', members: 8, weight: 24 },
    { level: 'platinum', members: 2, weight: 16 },
    { level: 'legend', members: 0, weight: 0 }
  ],
  outcomes: { passed: 6, defeated: 2, vetoed: 1, cancelled: 1 },
  byKind: { roadmap: 5, grant: 3, bounty: 2 },
  poolSeries: [{ at: day(0), balance: 50_000 }, { at: day(6), balance: 70_000 }, { at: day(12), balance: 98_000 }]
}))

async function mount() {
  const wrapper = await mountSuspended(DaoTab)
  await flushPromises()
  await new Promise(r => setTimeout(r, 0))
  await flushPromises()
  return wrapper
}

describe('getting a vote', () => {
  it('walks a signed-in non-member to one button that connects a wallet and joins', async () => {
    linked = false
    proposals = [ballot({})]
    const wrapper = await mount()
    const card = wrapper.find('[data-testid="dao-onboard"]')

    expect(card.exists()).toBe(true)
    expect(card.text()).toContain('Get your vote')
    // Their reputation's worth, before they touch a wallet (it counts up to it).
    await vi.waitFor(() => expect(wrapper.find('[data-testid="dao-weight"]').text()).toBe('3'))
    expect(wrapper.find('[data-testid="dao-join"]').text()).toContain('Connect a wallet and join')
    // On devnet, the one setting that makes Phantom work at all.
    expect(wrapper.find('[data-testid="dao-devnet-hint"]').text()).toContain('Testnet Mode')
    // The ballot card offers the join instead of buttons that would fail.
    expect(wrapper.find('[data-testid="dao-card-yes"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('Join the DAO to vote on this')
  })

  it('shrinks to a member strip that points at the ballots still waiting', async () => {
    linked = true
    proposals = [ballot({}), ballot({ id: 'p2', title: 'Already decided by me', myChoice: 'approve' })]
    const wrapper = await mount()

    expect(wrapper.find('[data-testid="dao-onboard"]').exists()).toBe(false)
    const strip = wrapper.find('[data-testid="dao-member"]')
    expect(strip.text()).toContain("You're a member")
    expect(strip.text()).toContain('Vote on 1 open ballot')
  })
})

describe('voting from the ballot', () => {
  it('casts a member vote in one tap, then says how they voted', async () => {
    linked = true
    proposals = [ballot({})]
    const wrapper = await mount()

    const yes = wrapper.find('[data-testid="dao-card-yes"]')
    expect(yes.exists()).toBe(true)
    await yes.trigger('click')
    await flushPromises()

    expect(castDaoVote).toHaveBeenCalledWith('p1', 'approve')
    expect(wrapper.find('[data-testid="dao-card-yes"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('You voted yes')
  })

  it('shows a live clock on an open ballot', async () => {
    linked = true
    proposals = [ballot({})]
    const wrapper = await mount()

    expect(wrapper.find('[data-testid="dao-card-clock"]').text()).toMatch(/\d+:\d{2}/)
  })
})

describe('an empty ballot', () => {
  it('offers the four kinds of proposal to start from', async () => {
    linked = true
    proposals = []
    const wrapper = await mount()
    const empty = wrapper.find('[data-testid="dao-empty"]')

    expect(empty.exists()).toBe(true)
    for (const title of ['Roadmap idea', 'Grant', 'Bounty', 'Revenue share']) {
      expect(empty.text()).toContain(title)
    }
  })
})

describe('the DAO in charts', () => {
  it('draws trends in the hero tiles', async () => {
    linked = true
    proposals = []
    const wrapper = await mount()

    for (const id of ['members', 'votes', 'pool']) {
      expect(wrapper.find(`[data-testid="dao-tile-${id}"] svg[role="img"]`).exists()).toBe(true)
    }
    await vi.waitFor(() => expect(wrapper.find('[data-testid="dao-tile-members"]').text()).toContain('+7 this week'))
  })

  it('opens Insights on votes per day, who holds the votes, decisions and the pool', async () => {
    linked = true
    proposals = []
    const wrapper = await mount()
    // The segmented control keeps a hidden mirror row of ghost buttons: skip it.
    const tab = wrapper.findAll('button')
      .filter(b => !b.element.closest('[aria-hidden="true"]'))
      .find(b => (b.attributes('aria-label') ?? b.text()).trim() === 'Insights')
    expect(tab).toBeTruthy()
    await tab!.trigger('click')
    await flushPromises()

    const insights = wrapper.find('[data-testid="dao-insights"]')
    expect(insights.exists()).toBe(true)
    const text = insights.text()
    for (const title of ['Votes cast', 'Who holds the votes', 'Decisions', 'Credits pool']) expect(text).toContain(title)
    // 6 of 10 decided proposals passed.
    expect(text).toContain('60%')
    // Power by level: one block per level that holds votes (bronze holds none).
    expect(insights.findAll('.dao-seg')).toHaveLength(3)
  })
})
