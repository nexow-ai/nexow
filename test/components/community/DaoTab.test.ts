// CommunityDaoTab: the pre-launch governance teaser — identity, the four
// pillars, and the dimmed first-ballot previews all render from i18n.

import { describe, it, expect, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import DaoTab from '~/components/community/DaoTab.vue'

enableAutoUnmount(afterEach)

describe('CommunityDaoTab', () => {
  it('renders the identity, pillars and ballot previews', async () => {
    const wrapper = await mountSuspended(DaoTab)
    const text = wrapper.text()
    expect(text).toContain('Nexow DAO')
    expect(text).toContain('Coming soon')
    for (const pillar of ['Propose', 'Vote', 'Treasury', 'Creator rewards']) {
      expect(text).toContain(pillar)
    }
    expect(text).toContain('First ballots')
    expect(text).toContain('Fund a community widget bounty program')
    // Vote bars carry their mock percentages.
    expect(wrapper.findAll('.proposal-bar')).toHaveLength(3)
    expect(text).toContain('72% for')
  })
})
