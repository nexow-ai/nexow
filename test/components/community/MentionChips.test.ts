// CommunityMentionChips — the receipt under a draft input saying which
// @mentions actually resolved to a profile. Its whole promise is that the row
// is trustworthy: one pill per RESOLVED profile, nothing for a typo, and the
// handle spelled out so you can see who is about to be notified.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MentionChips from '~/components/community/MentionChips.vue'
import type { MentionSuggestion } from '~/composables/community/useMentionSuggestions'

function profile(over: Partial<MentionSuggestion> = {}): MentionSuggestion {
  return {
    id: 'p1',
    username: 'ada',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    ...over
  }
}

const mount = (profiles: MentionSuggestion[]) =>
  mountSuspended(MentionChips, { props: { profiles } })

describe('CommunityMentionChips', () => {
  it('renders one chip per resolved profile, handle first', async () => {
    const wrapper = await mount([
      profile(),
      profile({ id: 'p2', username: 'grace', display_name: 'Grace Hopper' })
    ])
    // Each resolved mention is wrapped in UTooltip (the notify receipt).
    const chips = wrapper.findAllComponents({ name: 'UTooltip' })
    expect(chips).toHaveLength(2)
    // The handle is what the mention text contains, so the handle is what the
    // chip shows — not the display name.
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('@grace')
    expect(wrapper.text()).not.toContain('Ada Lovelace')
  })

  it('says who each chip will notify', async () => {
    const wrapper = await mount([profile()])
    expect(wrapper.findComponent({ name: 'UTooltip' }).props('text')).toBe('@ada will be notified')
  })

  it('shows the avatar of the profile it resolved to', async () => {
    const wrapper = await mount([profile({ avatar_url: 'https://cdn.test/ada.png' })])
    expect(wrapper.find('img[src="https://cdn.test/ada.png"]').exists()).toBe(true)
    expect(wrapper.find('img').attributes('alt')).toBe('ada')
  })

  it('renders no chips at all when nothing resolved', async () => {
    // An unresolved @token gets no pill — that is the signal.
    const wrapper = await mount([])
    expect(wrapper.findAllComponents({ name: 'UTooltip' })).toHaveLength(0)
    expect(wrapper.text().trim()).toBe('')
  })

  it('never prints a literal null for a profile without a handle', async () => {
    const wrapper = await mount([
      profile({ username: null, avatar_url: 'https://cdn.test/anon.png' })
    ])
    expect(wrapper.text()).not.toContain('null')
    expect(wrapper.find('img').attributes('alt')).toBe('')
  })
})
