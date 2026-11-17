// The Community panel's Search tab. A full column (it replaced a cramped popover):
// one field over people, widgets and posts, narrowed by a scope row. Before typing it
// is a place to start — recent searches, trending tags, the widget categories and
// people to follow; while typing, All previews each kind and a scope shows the list.
// Results open INSIDE the app: a post in the host's modal (`open-post`), a person in
// the profile peek. The search composable, trending store and navigation are mocked —
// each has its own suite and all of them talk to Supabase.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { computed, nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import CommunitySearchPanel from '~/components/community/CommunitySearchPanel.vue'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'
import type { CommunityFeedItem } from '~/types/profileFeed'

enableAutoUnmount(afterEach)

const query = ref('')
const results = ref<CommunityFeedItem[]>([])
const peopleResults = ref<CommunityPerson[]>([])
const peopleSuggestions = ref<CommunityPerson[]>([])
const togglePersonFollow = vi.fn(async (person: CommunityPerson) => {
  person.following = !person.following
  return {}
})

mockNuxtImport('useCommunitySearch', () => () => ({
  query,
  results,
  loading: ref(false),
  active: computed(() => query.value.trim().length >= 2),
  clear: () => { query.value = '' },
  peopleResults,
  peopleLoading: ref(false),
  peopleSuggestions,
  peopleSuggestionsLoading: ref(false),
  loadPeopleSuggestions: vi.fn(async () => {}),
  togglePersonFollow
}))

const tags = ref([{ tag: 'btc', postCount: 12, lastUsedAt: '2026-11-13T00:00:00Z' }])
mockNuxtImport('useCommunityTrending', () => () => ({ tags, loading: ref(false), load: vi.fn(async () => {}) }))

const openCommunityProfile = vi.fn()
mockNuxtImport('useCommunity', () => () => ({ openCommunityProfile }))
const openTag = vi.fn()
mockNuxtImport('useCommunityHashtag', () => () => ({ openTag }))
const signedIn = ref(true)
// userId: the widget results wear the mosaic card, whose heart and live reactions
// read it (signed-out here — nothing is fetched for a viewer's likes).
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: signedIn, userId: ref<string | null>(null) }))
const openAuth = vi.fn()
mockNuxtImport('useAuthModal', () => () => ({ openAuth }))

function person(id: string, name: string, over: Partial<CommunityPerson> = {}): CommunityPerson {
  return { id, username: name.toLowerCase(), display_name: name, avatar_url: null, following: false, relation: null, ...over }
}

function post(id: string, over: Partial<CommunityFeedItem> = {}): CommunityFeedItem {
  return {
    id,
    profile_id: 'a',
    body: `post ${id}`,
    kind: 'text',
    artifact: null,
    created_at: '2026-11-13T00:00:00Z',
    updated_at: '2026-11-13T00:00:00Z',
    like_count: 0,
    comment_count: 0,
    install_count: 0,
    view_count: 0,
    author_username: 'ada',
    author_display_name: 'Ada',
    author_avatar_url: null,
    author_country_code: null,
    author_accent_color: null,
    author_profile_theme: null,
    liked_by_viewer: false,
    following_author: false,
    media: [],
    ...over
  } as CommunityFeedItem
}

function widget(id: string, title: string, category = 'markets'): CommunityFeedItem {
  return post(id, { kind: 'widget', artifact: { kind: 'widget', title, versions: [], activeVersionId: null, category } })
}

beforeEach(() => {
  query.value = ''
  results.value = []
  peopleResults.value = []
  peopleSuggestions.value = [person('s1', 'Grace')]
  signedIn.value = true
  try { localStorage.removeItem('nexow-community-recent-searches') } catch { /* no storage */ }
  vi.clearAllMocks()
})

const mount = () => mountSuspended(CommunitySearchPanel, {
  global: { stubs: { CommunityLiveRoomsRail: true, CommunityTrendingRail: true } }
})

describe('CommunitySearchPanel — before typing', () => {
  it('offers places to start: trending tags, widget categories and people to follow', async () => {
    const wrapper = await mount()
    expect(wrapper.find('[data-testid="community-search-start"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="community-search-tag"]').text()).toContain('btc')
    expect(wrapper.findAll('[data-testid^="community-search-category-"]')).toHaveLength(11)
    expect(wrapper.text()).toContain('Grace')
  })

  it('a trending tag opens the feed filtered to it', async () => {
    const wrapper = await mount()
    await wrapper.find('[data-testid="community-search-tag"]').trigger('click')
    expect(openTag).toHaveBeenCalledWith('btc')
  })

  it('a category asks the host for Discover narrowed to it', async () => {
    const wrapper = await mount()
    await wrapper.find('[data-testid="community-search-category-fun"]').trigger('click')
    expect(wrapper.emitted('browse-category')?.[0]).toEqual(['fun'])
  })

  it('follows a suggested person from the row, and asks a visitor to sign in first', async () => {
    const wrapper = await mount()
    const follow = () => wrapper.findAll('button').find((b) => b.text() === 'Follow')!
    await follow().trigger('click')
    expect(togglePersonFollow).toHaveBeenCalledTimes(1)

    signedIn.value = false
    peopleSuggestions.value = [person('s2', 'Linus')]
    await nextTick()
    await follow().trigger('click')
    expect(openAuth).toHaveBeenCalled()
    expect(togglePersonFollow).toHaveBeenCalledTimes(1)
  })
})

describe('CommunitySearchPanel — searching', () => {
  beforeEach(() => {
    peopleResults.value = [person('p1', 'Satoshi'), person('p2', 'Sato'), person('p3', 'Satya'), person('p4', 'Sath')]
    results.value = [widget('w1', 'Sats ticker'), post('t1', { body: 'Sats are cheap today' })]
  })

  it('previews each kind under All, marking what matched', async () => {
    const wrapper = await mount()
    query.value = 'sat'
    await nextTick()
    expect(wrapper.find('[data-testid="community-search-people"]').findAll('[data-search-result]')).toHaveLength(3)
    expect(wrapper.find('[data-testid="community-search-widgets"]').text()).toContain('Sats ticker')
    expect(wrapper.find('[data-testid="community-search-posts"]').text()).toContain('Sats are cheap today')
    expect(wrapper.find('mark.search-hit').text().toLowerCase()).toBe('sat')
  })

  it('See all narrows to one kind and shows the whole list', async () => {
    const wrapper = await mount()
    query.value = 'sat'
    await nextTick()
    await wrapper.findAll('button').find((b) => b.text().includes('See all'))!.trigger('click')
    expect(wrapper.find('[data-testid="community-search-people"]').findAll('[data-search-result]')).toHaveLength(4)
    expect(wrapper.find('[data-testid="community-search-widgets"]').exists()).toBe(false)
  })

  it('opens a post in the host\'s modal and a person in the profile peek', async () => {
    const wrapper = await mount()
    query.value = 'sat'
    await nextTick()
    await wrapper.find('[data-testid="community-search-widgets"] [data-search-result]').trigger('click')
    expect(wrapper.emitted('open-post')?.[0]).toEqual(['w1'])
    await wrapper.find('[data-testid="community-search-people"] [data-search-result]').trigger('click')
    expect(openCommunityProfile).toHaveBeenCalledWith('satoshi')
  })

  it('Enter opens the first result and remembers the search', async () => {
    const wrapper = await mount()
    query.value = 'sat'
    await nextTick()
    await wrapper.find('[data-testid="community-search"] input').trigger('keydown', { key: 'Enter' })
    expect(openCommunityProfile).toHaveBeenCalledWith('satoshi')

    query.value = ''
    await nextTick()
    expect(wrapper.find('[data-testid="community-search-recent"]').text()).toContain('sat')
    await wrapper.find('[data-testid="community-search-recent"]').trigger('click')
    expect(query.value).toBe('sat')
  })

  it('says so when a scope has nothing', async () => {
    results.value = []
    const wrapper = await mount()
    query.value = 'sat'
    await nextTick()
    // The scope row is a `fill` segmented control: skip its hidden measuring row and
    // match the visible tab by label (it may be icon-only, with the label in aria-label).
    const tab = wrapper.findAll('button')
      .filter((b) => !b.element.closest('[aria-hidden="true"]'))
      .find((b) => (b.attributes('aria-label') ?? b.text()).trim().startsWith('Widgets'))!
    await tab.trigger('click')
    expect(wrapper.find('[data-testid="community-search-empty"]').text()).toContain('Nothing matches “sat”')
  })
})
