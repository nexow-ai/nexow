// CommunityDaoTab: the pre-launch teaser until the deployment's DAO is configured
// (and migrated), then the live governance surface — header stats from the
// overview, the ballot list from the chain mirror, the inner tabs.

import { describe, it, expect, afterEach } from 'vitest'
import { mountSuspended, registerEndpoint } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises } from '@vue/test-utils'
import DaoTab from '~/components/community/DaoTab.vue'
import { __resetDaoForTests } from '~/composables/dao/useDao'

enableAutoUnmount(afterEach)
afterEach(() => __resetDaoForTests())

let configEnabled = false

registerEndpoint('/api/dao/config', () => ({
  enabled: configEnabled,
  reason: configEnabled ? undefined : 'not_configured',
  cluster: 'devnet',
  programId: 'GovER5Lthms3bLBqWub97yVrMmEogzX7xNjdXpPPCVZw',
  realm: '', communityMint: '', councilMint: '', usdcMint: '', treasuryGovernance: '', bountyGovernance: '',
  treasury: { native: '', usdc: '' }, escrow: { native: '', usdc: '' }, feePayer: '', councilWallets: [],
  proposeMinWeight: 3, votingTime: 259200, cooloffTime: 86400
}))
registerEndpoint('/api/dao/overview', () => ({
  treasury: { sol: 50_000_000, usdcUnits: '1234500000' },
  escrow: { sol: 0, usdcUnits: '0' },
  pool: { balance: 98000, reserved: 0 },
  members: 42,
  totalWeight: 120,
  feeBps: 0,
  activeProposals: 1,
  activity: []
}))
registerEndpoint('/api/dao/proposals', () => [{
  id: 'p1', kind: 'roadmap', governance: 'treasury', authorId: null, authorUsername: 'ada', authorWallet: 'x',
  title: 'Open-source the widget runtime', body: '', payload: { kind: 'roadmap', area: 'widgets' }, payloadHash: 'a'.repeat(64),
  descriptionLink: '', onchainPubkey: 'x', state: 'voting', tamperedReason: null, yesWeight: 30, noWeight: 10, vetoWeight: 0,
  voterCount: 9, votingAt: null, votingEndsAt: null, cooloffEndsAt: null, txSignatures: {}, postId: null, createdAt: '2026-11-01T00:00:00Z'
}])

describe('CommunityDaoTab', () => {
  it('shows the teaser while the DAO is not configured', async () => {
    configEnabled = false
    const wrapper = await mountSuspended(DaoTab)
    await flushPromises()
    const text = wrapper.text()
    expect(text).toContain('Nexow DAO')
    expect(text).toContain('Coming soon')
    for (const pillar of ['Propose', 'Vote', 'Treasury', 'Creator rewards']) {
      expect(text).toContain(pillar)
    }
    expect(wrapper.findAll('.proposal-bar')).toHaveLength(3)
  })

  it('switches to live governance once configured', async () => {
    configEnabled = true
    const wrapper = await mountSuspended(DaoTab)
    await flushPromises()
    await new Promise(r => setTimeout(r, 0))
    await flushPromises()
    const text = wrapper.text()
    expect(text).not.toContain('Coming soon')
    expect(text).toContain('Devnet')
    expect(text).toContain('42')
    expect(text).toContain('98,000')
    expect(text).toContain('Open-source the widget runtime')
    expect(text).toContain('75% for')
    expect(wrapper.find('.dao-live').exists()).toBe(true)
  })
})
