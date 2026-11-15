// "Profiles to follow" — the cards in Discover's mosaic band. The suggestions are the people
// composable's (suggested_profiles); the cards add what makes a builder worth following:
// a line about them, follower count, their recent widgets. Signed-out, Follow asks you to
// sign in; signed-in it follows, and the card stays put saying "Following".
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import FollowCards from '~/components/community/FollowCards.vue'
import { CARD_WIDGETS, widgetsByAuthor } from '~/composables/community/useFollowCards'

const people = vi.hoisted(() => ({
  suggestions: null as unknown as { value: unknown[] },
  loadSuggestions: vi.fn(async () => {}),
  toggleFollow: vi.fn(async () => ({}))
}))
const authed = vi.hoisted(() => ({ value: true }))
const openAuth = vi.hoisted(() => vi.fn())

mockNuxtImport('useCommunityPeople', () => () => people)
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: authed }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth }))

vi.mock('~/composables/community/useFollowCards', async (importOriginal) => {
  const real = await importOriginal<typeof import('~/composables/community/useFollowCards')>()
  return {
    ...real,
    useFollowCards: () => ({
      enrich: vi.fn(async () => {}),
      extrasFor: (id: string) => id === 'p1'
        ? {
            description: 'Charts for tide nerds.',
            bannerUrl: null,
            accentColor: '#2563EB',
            isOfficial: true,
            followers: 42,
            widgets: [{ postId: 'w1', title: 'Tides', icon: 'https://x.io/i.png' }]
          }
        : null
    })
  }
})

const person = (id: string, name: string) => ({ id, username: name.toLowerCase(), display_name: name, avatar_url: null, following: false, relation: null })

beforeEach(() => {
  people.suggestions = ref([person('p1', 'Ada'), person('p2', 'Linus')])
  people.loadSuggestions.mockClear()
  people.toggleFollow.mockClear()
  openAuth.mockClear()
  authed.value = true
  localStorage.clear()
})

describe('CommunityFollowCards', () => {
  it('keeps suggestions hidden across remounts and allows explicit reopening', async () => {
    const wrapper = await mountSuspended(FollowCards)
    await wrapper.find('[data-testid="follow-cards-toggle"]').trigger('click')
    expect(wrapper.findAll('[data-testid="follow-card"]')).toHaveLength(0)
    wrapper.unmount()
    const reopened = await mountSuspended(FollowCards)
    expect(reopened.findAll('[data-testid="follow-card"]')).toHaveLength(0)
    await reopened.find('[data-testid="follow-cards-toggle"]').trigger('click')
    expect(reopened.findAll('[data-testid="follow-card"]')).toHaveLength(2)
    reopened.unmount()
  })

  it('shows a card per suggestion, with what the person builds', async () => {
    const wrapper = await mountSuspended(FollowCards)
    const cards = wrapper.findAll('[data-testid="follow-card"]')
    expect(cards).toHaveLength(2)
    expect(cards[0]!.text()).toContain('Ada')
    expect(cards[0]!.text()).toContain('Charts for tide nerds.')
    expect(cards[0]!.text()).toContain('42')
    expect(cards[0]!.find('img[src="https://x.io/i.png"]').exists()).toBe(true)
    // No extras yet: still a usable card.
    expect(cards[1]!.text()).toContain('Linus')
    expect(people.loadSuggestions).toHaveBeenCalled()
  })

  it('follows, and the card stays with "Following"', async () => {
    const wrapper = await mountSuspended(FollowCards)
    await wrapper.findAll('[data-testid="follow-card-follow"]')[0]!.trigger('click')
    await flushPromises()
    expect(people.toggleFollow).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1', following: false }))
    expect(wrapper.findAll('[data-testid="follow-card"]')).toHaveLength(2)
    expect(wrapper.findAll('[data-testid="follow-card-follow"]')[0]!.text()).toContain('Following')
  })

  it('asks a signed-out viewer to sign in instead of following', async () => {
    authed.value = false
    const wrapper = await mountSuspended(FollowCards)
    await wrapper.findAll('[data-testid="follow-card-follow"]')[0]!.trigger('click')
    expect(openAuth).toHaveBeenCalled()
    expect(people.toggleFollow).not.toHaveBeenCalled()
  })

  it('opens the profile from the card', async () => {
    const wrapper = await mountSuspended(FollowCards)
    await wrapper.findAll('[data-testid="follow-card"] button')[0]!.trigger('click')
    expect(wrapper.emitted('openProfile')).toEqual([['ada']])
  })

  it('renders nothing without suggestions', async () => {
    people.suggestions = ref([])
    const wrapper = await mountSuspended(FollowCards)
    expect(wrapper.find('[data-testid="follow-cards"]').exists()).toBe(false)
  })
})

describe('widgetsByAuthor', () => {
  it('keeps the newest few widgets per person, and only real icon URLs', () => {
    const rows = [
      ...Array.from({ length: CARD_WIDGETS + 2 }, (_, i) => ({ id: `a${i}`, profile_id: 'a', title: `A${i}`, icon: { url: 'https://x.io/a.png' } })),
      { id: 'b0', profile_id: 'b', title: ' B ', icon: { url: 'javascript:alert(1)' } }
    ]
    const out = widgetsByAuthor(rows)
    expect(out.a!.map((w) => w.postId)).toEqual(['a0', 'a1', 'a2'])
    expect(out.b).toEqual([{ postId: 'b0', title: 'B', icon: null }])
  })
})
