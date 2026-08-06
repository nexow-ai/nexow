import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { nextTick, ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import SearchPopover from '~/components/community/SearchPopover.vue'
import type { CommunityPerson } from '~/composables/community/useCommunityPeople'

enableAutoUnmount(afterEach)

const loadPeopleSuggestions = vi.fn(async () => {})

const search = {
  query: ref(''),
  results: ref([]),
  loading: ref(false),
  active: ref(false),
  clear: vi.fn(),
  peopleResults: ref<CommunityPerson[]>([]),
  peopleLoading: ref(false),
  peopleSuggestions: ref<CommunityPerson[]>([]),
  peopleSuggestionsLoading: ref(false),
  loadPeopleSuggestions,
  togglePersonFollow: vi.fn(async () => ({}))
}

mockNuxtImport('useCommunitySearch', () => () => search)

beforeEach(() => {
  search.query.value = ''
  search.results.value = []
  search.loading.value = false
  search.active.value = false
  search.peopleResults.value = []
  search.peopleLoading.value = false
  search.peopleSuggestions.value = []
  search.peopleSuggestionsLoading.value = false
  loadPeopleSuggestions.mockClear()
})

describe('CommunitySearchPopover', () => {
  it('renders the search trigger button', async () => {
    const wrapper = await mountSuspended(SearchPopover)
    expect(wrapper.find('button[aria-label="Search people and posts"]').exists()).toBe(true)
  })

  it('shows the search hint and kind toggle once opened', async () => {
    await mountSuspended(SearchPopover, { props: { open: true } })
    await nextTick()
    // Popover content teleports to the body.
    const text = document.body.textContent ?? ''
    expect(text).toContain('Search for people to follow.')
    for (const label of ['People', 'Posts']) {
      expect(document.body.querySelector(`button[aria-label="${label}"]`)).toBeTruthy()
    }
  })

  it('loads and shows suggested public profiles when opened', async () => {
    search.peopleSuggestions.value = [{
      id: 'p1',
      username: 'ada',
      display_name: 'Ada Lovelace',
      avatar_url: null,
      following: false,
      relation: null
    }]

    await mountSuspended(SearchPopover, { props: { open: true } })
    await nextTick()

    expect(loadPeopleSuggestions).toHaveBeenCalled()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Suggested')
    expect(text).toContain('Ada Lovelace')
    expect(text).toContain('@ada')
    expect(text).not.toContain('Search for people to follow.')
  })
})
